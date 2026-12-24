//! Bots own schedules and runs. A workspace lists its members’ current schedules.
pub(super) mod days;
mod recurrence;

use super::live::TaskListEvents;
use crate::{
    agent::task_management_tools::ScheduleCall,
    app::error::ApiError,
    task_store::{BotSchedule, BotScheduleRun, TaskStore, TaskStoreError, TaskStoreTables},
};
use chrono::{DateTime, SecondsFormat, Utc};
use recurrence::Timing;
use serde_json::{Value, json};
use std::collections::{HashMap, hash_map::Entry};
use uuid::Uuid;

#[derive(Clone)]
pub(super) struct Schedules {
    store: TaskStore,
    events: TaskListEvents,
}

const ENDED: &str = "No remaining schedule with that ID for this bot.";

impl Schedules {
    pub(super) fn new(store: TaskStore, events: TaskListEvents) -> Self {
        Self { store, events }
    }

    pub(super) async fn execute(
        self,
        caller: String,
        command: ScheduleCall,
    ) -> Result<Value, String> {
        tokio::task::spawn_blocking(move || match command {
            ScheduleCall::Transfer(transfers) => {
                let answer = self
                    .store
                    .transaction(|tables| transfer_schedules(tables, &caller, transfers))
                    .map_err(error)?;
                self.events.refresh_bot_schedules();
                Ok(answer)
            }
            ScheduleCall::List => {
                let rows = self
                    .store
                    .read(|t| {
                        let id = owner(t, &caller)?;
                        t.current_schedules(&id)
                    })
                    .map_err(error)?;
                let schedules = rows
                    .iter()
                    .map(|row| settings(row, true))
                    .collect::<Result<Vec<_>, _>>()?;
                Ok(json!({"schedules":schedules}))
            }
            ScheduleCall::Read(id) => {
                detail(&self.store, Reader::Task(&caller), &id).map_err(error)
            }
            ScheduleCall::Runs(cursor) => {
                let id = self.store.read(|t| owner(t, &caller)).map_err(error)?;
                history(&self.store, &id, cursor.as_deref()).map_err(error)
            }
            ScheduleCall::Cancel(id) => {
                let changed = self
                    .store
                    .transaction(|t| {
                        let bot = owner(t, &caller)?;
                        if let Some(row) = t.schedule(&id)?
                            && row.bot_id == bot
                            && let Some(at) = row.next_run_at
                        {
                            return t.advance_schedule(&id, at, None);
                        }
                        Ok(false)
                    })
                    .map_err(error)?;
                if !changed {
                    return Err(ENDED.into());
                }
                self.events.refresh_bot_schedules();
                Ok(json!({"scheduleId":id,"cancelled":true}))
            }
            ScheduleCall::Save {
                replace,
                issue_id,
                name,
                prompt,
                dtstart,
                rrule,
            } => {
                let timing = match dtstart {
                    Some(start) => {
                        let rule = Timing::parse(&start, rrule.as_deref())?;
                        let first = rule.first(Utc::now().timestamp_millis())?;
                        Some((start, rrule, first))
                    }
                    None if replace.is_some() && rrule.is_none() => None,
                    None => return Err("Specify dtstart for a new schedule or a new rrule.".into()),
                };

                let saved = self
                    .store
                    .transaction(|t| {
                        let bot_id = owner(t, &caller)?;
                        let workspace_id = t
                            .bot_for_task(&caller)?
                            .ok_or(TaskStoreError::InvalidRow("bot"))?
                            .workspace_id;
                        let original = match &replace {
                            Some(id) => {
                                let Some(row) = t.schedule(id)?.filter(|row| row.bot_id == bot_id)
                                else {
                                    return Ok(None);
                                };
                                let Some(at) = row.next_run_at else {
                                    return Ok(None);
                                };
                                Some((row, at))
                            }
                            None => None,
                        };

                        let issue_id = issue_id.unwrap_or_else(|| {
                            original.as_ref().and_then(|(row, _)| row.issue_id.clone())
                        });
                        if let Some(id) = &issue_id
                            && t.issue(id)?
                                .is_none_or(|row| row.workspace_id != workspace_id)
                        {
                            return Err(TaskStoreError::BoardInput(
                                "Unknown issue for this bot.".into(),
                            ));
                        }
                        if timing
                            .as_ref()
                            .is_some_and(|(_, _, at)| *at <= Utc::now().timestamp_millis())
                        {
                            return Err(TaskStoreError::InvalidRow(
                                "dtstart must still be in the future",
                            ));
                        }

                        // Keep the original anchor and remaining count even after a long delay.
                        let inherited = if let Some((row, at)) = original {
                            if !t.advance_schedule(&row.schedule_id, at, None)? {
                                return Ok(None);
                            }
                            Some((row.dtstart, row.rrule, at))
                        } else {
                            None
                        };
                        let (dtstart, rrule, next_run_at) = timing
                            .or(inherited)
                            .ok_or(TaskStoreError::InvalidRow("dtstart"))?;

                        let row = BotSchedule {
                            previous_schedule_id: replace,
                            issue_id,
                            schedule_id: Uuid::now_v7().to_string(),
                            bot_id,
                            name,
                            prompt,
                            dtstart,
                            rrule,
                            next_run_at: Some(next_run_at),
                        };

                        t.insert_schedule(&row)?;
                        Ok(Some(row))
                    })
                    .map_err(error)?
                    .ok_or(ENDED)?;

                self.events.refresh_bot_schedules();

                let mut result = settings(&saved, true)?;
                result["prompt"] = json!(saved.prompt);
                Ok(result)
            }
        })
        .await
        .map_err(error)?
    }

    pub(super) fn due(&self, now: i64) -> Result<Vec<(BotSchedule, String)>, TaskStoreError> {
        self.store.read(|t| {
            let mut due = Vec::new();
            for row in t.due_schedules(now)? {
                if let Some(bot) = t.managed_bot(&row.bot_id)? {
                    due.push((row, bot.task_id));
                }
            }
            Ok(due)
        })
    }

    /// A successful commit hands off exactly this occurrence, even if submission later fails.
    pub(super) fn claim(
        &self,
        row: &BotSchedule,
        task: &str,
        clock: impl Fn() -> i64,
    ) -> Result<Option<(i64, String)>, String> {
        enum Advance {
            Stale,
            Recalculate,
            Committed(i64),
        }

        let Some(expected) = row.next_run_at else {
            return Ok(None);
        };
        let timing = Timing::parse(&row.dtstart, row.rrule.as_deref())?;
        loop {
            let now = clock();
            if now < expected {
                return Ok(None);
            }
            let next = timing.after(now)?;

            // Computing an old COUNT or waiting for the store can cross another minute.
            let advance = self
                .store
                .transaction(|t| {
                    if t.managed_bot(&row.bot_id)?
                        .is_none_or(|bot| bot.task_id != task)
                        || t.managed_task(task)?
                            .is_none_or(|m| m.archived_at_ms.is_some())
                        || t.schedule(&row.schedule_id)?.is_none_or(|current| {
                            current.bot_id != row.bot_id || current.next_run_at != Some(expected)
                        })
                    {
                        return Ok(Advance::Stale);
                    }
                    let at = clock();
                    if at < expected {
                        return Ok(Advance::Stale);
                    }
                    if at < now || next.is_some_and(|ms| ms <= at) {
                        return Ok(Advance::Recalculate);
                    }
                    if t.advance_schedule(&row.schedule_id, expected, next)? {
                        Ok(Advance::Committed(at))
                    } else {
                        Ok(Advance::Stale)
                    }
                })
                .map_err(error)?;

            match advance {
                Advance::Stale => return Ok(None),
                Advance::Recalculate => continue,
                Advance::Committed(at) => {
                    self.events.refresh_bot_schedules();
                    return Ok(Some((at, timing.zone)));
                }
            }
        }
    }

    pub(super) fn record(&self, run: &BotScheduleRun) -> Result<(), TaskStoreError> {
        self.store.transaction(|t| {
            // Claim decided the recipient. A later transfer keeps the same schedule ID.
            if t.schedule(&run.schedule_id)?.is_some() {
                t.insert_schedule_run(run)?;
            }
            Ok(())
        })?;
        self.events.refresh_bot_schedules();
        Ok(())
    }
}

// Validate all the recipients and version chains before changing any owner.
// A run keeps its schedule ID, including a receipt recorded after the transfer.
fn transfer_schedules(
    tables: &mut TaskStoreTables<'_>,
    caller: &str,
    transfers: Vec<(String, String)>,
) -> Result<Value, TaskStoreError> {
    let sender = owner(tables, caller)?;
    let workspace = tables
        .managed_bot(&sender)?
        .ok_or(TaskStoreError::InvalidRow("bot"))?
        .workspace_id;

    let mut changes = HashMap::new();
    let mut transferred = Vec::with_capacity(transfers.len());
    for (id, target) in transfers {
        if sender == target
            || tables
                .managed_bot(&target)?
                .is_none_or(|bot| bot.workspace_id != workspace)
        {
            return Err(TaskStoreError::BoardInput(
                "Choose another bot in the same workspace.".into(),
            ));
        }

        let mut next = Some(id.clone());
        while let Some(key) = next {
            let version = tables
                .schedule(&key)?
                .filter(|row| row.bot_id == sender && (key != id || row.next_run_at.is_some()))
                .ok_or_else(|| TaskStoreError::BoardInput(ENDED.into()))?;

            if changes.insert(key, target.clone()).is_some() {
                return Err(TaskStoreError::BoardInput(
                    "Duplicate schedule in transfer.".into(),
                ));
            }

            next = version.previous_schedule_id;
        }

        transferred.push(json!({ "scheduleId": id, "targetBotId": target }));
    }

    for (id, target) in changes {
        tables.transfer_schedule(&id, &target)?;
    }

    Ok(json!({ "transferred": transferred }))
}

pub(super) fn workspace_snapshot(store: &TaskStore, id: &str) -> Result<Value, String> {
    let rows = store
        .read(|t| {
            if t.workspace(id)?.is_none() {
                return Err(TaskStoreError::InvalidRow("workspace_id"));
            }

            workspace_rows(t, id)
        })
        .map_err(error)?;

    let schedules = rows
        .into_iter()
        .map(|(row, name)| {
            let mut item = settings(&row, false)?;
            item["botId"] = json!(row.bot_id);
            item["botName"] = json!(name);
            Ok::<_, String>(item)
        })
        .collect::<Result<Vec<_>, _>>()?;

    Ok(json!({ "workspaceId": id, "schedules": schedules }))
}

pub(super) fn workspace_rows(
    t: &mut TaskStoreTables<'_>,
    workspace: &str,
) -> Result<Vec<(BotSchedule, String)>, TaskStoreError> {
    let mut rows = vec![];
    for bot in t
        .managed_bots()?
        .into_iter()
        .filter(|b| b.workspace_id == workspace)
    {
        let schedules = t.current_schedules(&bot.bot_id)?;
        if schedules.is_empty() {
            continue;
        }

        let name = t
            .managed_task(&bot.task_id)?
            .ok_or(TaskStoreError::InvalidRow("managed_bots.task_id"))?
            .display_name;
        rows.extend(schedules.into_iter().map(|s| (s, name.clone())));
    }

    rows.sort_by(|(a, _), (b, _)| {
        (a.next_run_at, &a.schedule_id).cmp(&(b.next_run_at, &b.schedule_id))
    });

    Ok(rows)
}

pub(super) enum Reader<'a> {
    Bot(&'a str),
    Task(&'a str),
}

pub(super) fn detail(store: &TaskStore, reader: Reader<'_>, id: &str) -> Result<Value, ApiError> {
    let found = store
        .read(|t| {
            let bot = match reader {
                Reader::Task(task) => owner(t, task)?,
                Reader::Bot(bot_id) => {
                    let Some(bot) = t.managed_bot(bot_id)? else {
                        return Ok(None);
                    };
                    owner(t, &bot.task_id)?
                }
            };

            let Some(row) = t.schedule(id)?.filter(|row| row.bot_id == bot) else {
                return Ok(None);
            };

            let (previous, next) = t.schedule_neighbors(&row)?;
            Ok(Some((row, previous, next)))
        })
        .map_err(|e| ApiError::Internal(error(e)))?;

    let (row, previous, next) = found.ok_or_else(|| ApiError::NotFound {
        code: "schedule_not_found",
        message: "Schedule not found.".into(),
    })?;

    let mut item = settings(&row, true).map_err(ApiError::Internal)?;
    item["active"] = json!(row.next_run_at.is_some());
    item["prompt"] = json!(row.prompt);
    item["previousScheduleId"] = json!(previous);
    item["nextScheduleId"] = json!(next);

    Ok(item)
}

const PAGE: usize = 20;

fn history(store: &TaskStore, id: &str, before: Option<&str>) -> Result<Value, ApiError> {
    let key = before.map(|raw| cursor(id, raw)).transpose()?;
    let page = store
        .read(|t| {
            let Some(bot) = t.managed_bot(id)? else {
                return Ok(None);
            };
            owner(t, &bot.task_id)?;
            let ids = t.schedule_ids(id)?;
            let mut runs = t.schedule_runs(&ids, key, (PAGE + 1) as i64)?;
            let more = runs.len() > PAGE;
            runs.truncate(PAGE);
            let mut settings = HashMap::new();
            for run in &runs {
                if let Entry::Vacant(entry) = settings.entry(run.schedule_id.clone()) {
                    entry.insert(
                        t.schedule(&run.schedule_id)?
                            .filter(|row| row.bot_id == id)
                            .ok_or(TaskStoreError::InvalidRow("schedule_id"))?,
                    );
                }
            }
            Ok(Some((runs, settings, more)))
        })
        .map_err(|e| ApiError::Internal(error(e)))?;

    let (runs, settings, more) = page.ok_or_else(|| ApiError::NotFound {
        code: "bot_not_found",
        message: "Bot not found.".into(),
    })?;
    let next_cursor = runs
        .last()
        .filter(|_| more)
        .map(|r| format!("{id}:{}:{}", r.attempted_at, r.run_id));
    let settings = settings
        .into_iter()
        .map(|(id, row)| Ok((id, summary(&row)?)))
        .collect::<Result<HashMap<_, _>, String>>()
        .map_err(ApiError::Internal)?;
    let items = runs
        .into_iter()
        .map(|r| {
            json!({
                "runId":r.run_id,"schedule":settings[&r.schedule_id],
                "scheduledAt":instant(r.scheduled_at),"attemptedAt":instant(r.attempted_at),
                "result":r.result,"reason":r.reason,
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({"runs":items,"nextCursor":next_cursor}))
}

pub(super) fn instant(ms: i64) -> String {
    DateTime::from_timestamp_millis(ms)
        .expect("schedule instant")
        .to_rfc3339_opts(SecondsFormat::AutoSi, true)
}

pub(super) fn owner(t: &mut TaskStoreTables<'_>, caller: &str) -> Result<String, TaskStoreError> {
    if let Some(bot) = t.bot_for_task(caller)?
        && t.managed_task(caller)?
            .is_some_and(|m| m.archived_at_ms.is_none())
    {
        return Ok(bot.bot_id);
    }
    Err(TaskStoreError::InvalidRow("active bot required"))
}

fn summary(row: &BotSchedule) -> Result<Value, String> {
    let mut item = Timing::parse(&row.dtstart, row.rrule.as_deref())?.describe();
    item["scheduleId"] = json!(row.schedule_id);
    item["name"] = json!(row.name);
    Ok(item)
}

fn settings(row: &BotSchedule, raw: bool) -> Result<Value, String> {
    let mut item = summary(row)?;
    item["issueId"] = json!(row.issue_id);
    item["nextRunAt"] = json!(row.next_run_at.map(instant));

    if raw {
        item["dtstart"] = json!(row.dtstart);
        if let Some(rule) = &row.rrule {
            item["rrule"] = json!(rule);
        }
    }

    Ok(item)
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn cursor<'a>(bot: &str, raw: &'a str) -> Result<(i64, &'a str), ApiError> {
    let invalid = || ApiError::BadRequest {
        code: "invalid_schedule_cursor",
        message: "Invalid schedule history cursor.".into(),
    };

    let (owner, rest) = raw.split_once(':').ok_or_else(invalid)?;
    let (time, id) = rest.split_once(':').ok_or_else(invalid)?;
    if owner != bot || Uuid::parse_str(id).is_err() {
        return Err(invalid());
    }
    Ok((time.parse().map_err(|_| invalid())?, id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::tasks::board;
    use crate::task_store::{BoardIssue, IssuePlacement, ManagedTask, RunBy};
    use std::collections::HashSet;

    fn service() -> Schedules {
        let store = TaskStore::memory().unwrap();
        store
            .transaction(|t| {
                for task in ["pm", "review", "regular"] {
                    t.insert_managed_task(&ManagedTask::new(task, RunBy::Codex, None, None, None))?;
                }
                t.insert_bot("a", "pm")?;
                t.insert_bot("b", "review")
            })
            .unwrap();
        Schedules::new(store, TaskListEvents::new())
    }

    fn command(replace: Option<&str>, start: Option<&str>, rule: Option<&str>) -> ScheduleCall {
        ScheduleCall::Save {
            issue_id: None,
            replace: replace.map(str::to_owned),
            name: if replace.is_some() { "New" } else { "Original" }.into(),
            prompt: "  verify\n".into(),
            dtstart: start.map(str::to_owned),
            rrule: rule.map(str::to_owned),
        }
    }

    fn row(s: &Schedules, id: &str) -> BotSchedule {
        s.store.read(|t| t.schedule(id)).unwrap().unwrap()
    }

    #[tokio::test]
    async fn first_run_is_not_required_to_navigate_both_ways_and_only_within_one_bot() {
        let s = service();

        let a = save_version(&s, None, "  first\n").await;
        let b = save_version(&s, Some(&a), "second").await;
        let c = save_version(&s, Some(&b), "third").await;

        assert_eq!(history(&s.store, "a", None).unwrap()["runs"], json!([]));

        for (id, prompt, previous, next) in [
            (&a, "  first\n", None, Some(&b)),
            (&b, "second", Some(&a), Some(&c)),
            (&c, "third", Some(&b), None),
        ] {
            let call = ScheduleCall::Read(id.clone());
            let item = s.clone().execute("pm".into(), call.clone()).await.unwrap();

            assert_eq!(item, detail(&s.store, Reader::Bot("a"), id).unwrap());
            assert_eq!(item["prompt"], prompt);
            assert_eq!(item["active"], id == &c);
            assert_eq!(item["previousScheduleId"], json!(previous));
            assert_eq!(item["nextScheduleId"], json!(next));

            assert!(detail(&s.store, Reader::Bot("b"), id).is_err());
            assert!(
                s.clone()
                    .execute("review".into(), call.clone())
                    .await
                    .is_err()
            );
            assert!(s.clone().execute("regular".into(), call).await.is_err());
        }

        s.clone()
            .execute("pm".into(), ScheduleCall::Cancel(c.clone()))
            .await
            .unwrap();

        let last = detail(&s.store, Reader::Bot("a"), &c).unwrap();
        let middle = detail(&s.store, Reader::Bot("a"), &b).unwrap();

        assert_eq!(last["active"], false);
        assert_eq!(last["previousScheduleId"], b);
        assert_eq!(last["nextScheduleId"], Value::Null);
        assert_eq!(middle["nextScheduleId"], c);
    }

    #[tokio::test]
    async fn a_cross_bot_link_is_hidden_in_both_directions() {
        let s = service();
        let saved = s
            .clone()
            .execute("pm".into(), command(None, Some("20990101T000000Z"), None))
            .await
            .unwrap();
        let id = saved["scheduleId"].as_str().unwrap();

        // Simulate a bad stored link that replace_schedule would reject.
        let foreign = BotSchedule {
            schedule_id: "foreign".into(),
            bot_id: "b".into(),
            previous_schedule_id: Some(id.into()),
            ..row(&s, id)
        };
        s.store
            .transaction(|t| t.insert_schedule(&foreign))
            .unwrap();

        let source = detail(&s.store, Reader::Bot("a"), id).unwrap();
        let target = detail(&s.store, Reader::Bot("b"), "foreign").unwrap();

        assert_eq!(source["nextScheduleId"], Value::Null);
        assert_eq!(target["previousScheduleId"], Value::Null);
    }

    async fn save_version(service: &Schedules, previous: Option<&str>, prompt: &str) -> String {
        let request = ScheduleCall::Save {
            replace: previous.map(str::to_owned),
            issue_id: None,
            name: "Daily".into(),
            prompt: prompt.into(),
            dtstart: previous.is_none().then(|| "20990101T000000Z".into()),
            rrule: None,
        };

        let saved = service.clone().execute("pm".into(), request).await.unwrap();
        saved["scheduleId"].as_str().unwrap().to_owned()
    }

    #[tokio::test]
    async fn replacing_can_change_issues_and_timing_only_for_valid_input() {
        let s = service();

        s.store
            .transaction(|t| {
                board::insert_issues(
                    t,
                    &["a", "b"].map(|bot| BoardIssue {
                        workspace_id: bot.into(),
                        issue_id: format!("issue-{bot}"),
                        title: "Release".into(),
                        description: String::new(),
                        task_id: None,
                        bot_id: None,
                        placement: IssuePlacement::Closed { at: 1 },
                    }),
                )
            })
            .unwrap();

        let start = "20990101T000000Z";
        let first = s
            .clone()
            .execute("pm".into(), command(None, Some(start), Some("FREQ=DAILY")))
            .await
            .unwrap();
        let id = first["scheduleId"].as_str().unwrap();
        let original = row(&s, id);

        let change = |bot: &str| ScheduleCall::Save {
            issue_id: Some(Some(format!("issue-{bot}"))),
            replace: Some(id.into()),
            name: "Once".into(),
            prompt: "Review".into(),
            dtstart: Some("20990201T000000Z".into()),
            rrule: None,
        };

        for invalid in [change("b"), command(Some(id), None, Some("FREQ=DAILY"))] {
            assert!(s.clone().execute("pm".into(), invalid).await.is_err());
            assert_eq!(row(&s, id), original);
        }

        let once = s.clone().execute("pm".into(), change("a")).await.unwrap();
        assert_eq!(once["issueId"], "issue-a");
        assert_eq!(once["dtstart"], "20990201T000000Z");
        assert!(once.get("rrule").is_none());

        let repeated = s
            .clone()
            .execute(
                "pm".into(),
                command(
                    once["scheduleId"].as_str(),
                    Some(start),
                    Some("FREQ=WEEKLY"),
                ),
            )
            .await
            .unwrap();

        assert_eq!(repeated["issueId"], "issue-a");
        assert_eq!(repeated["rrule"], "FREQ=WEEKLY");
        assert_eq!(repeated["dtstart"], start);
    }

    #[tokio::test]
    async fn concurrent_replacement_or_cancellation_retires_the_original_once() {
        for cancel in [true, false] {
            let s = service();
            let saved = s
                .clone()
                .execute("pm".into(), command(None, Some("20990101T000000Z"), None))
                .await
                .unwrap();
            let id = saved["scheduleId"].as_str().unwrap();
            let stale = row(&s, id);

            let other = if cancel {
                ScheduleCall::Cancel(id.into())
            } else {
                command(Some(id), None, None)
            };

            let (one, two) = tokio::join!(
                s.clone()
                    .execute("pm".into(), command(Some(id), None, None)),
                s.clone().execute("pm".into(), other)
            );

            assert_ne!(one.is_ok(), two.is_ok());
            assert!(
                s.claim(&stale, "pm", || stale.next_run_at.unwrap())
                    .unwrap()
                    .is_none()
            );

            let winner = one.or(two).unwrap();
            let next = &detail(&s.store, Reader::Bot("a"), id).unwrap()["nextScheduleId"];

            if winner["cancelled"] == true {
                assert!(next.is_null());
            } else {
                assert_eq!(next, &winner["scheduleId"]);
            }
        }
    }

    #[tokio::test]
    async fn current_list_orders_only_owned_remaining_schedules_and_preserves_timing_text() {
        let s = service();
        assert_eq!(
            history(&s.store, "a", None).unwrap(),
            json!({"runs":[],"nextCursor":null})
        );
        assert!(history(&s.store, "missing", None).is_err());

        let repeating = command(
            None,
            Some("TZID=Asia/Seoul:20991215T090000"),
            Some("FREQ=DAILY;COUNT=2"),
        );
        let old = s
            .clone()
            .execute("pm".into(), repeating.clone())
            .await
            .unwrap();
        s.clone().execute("review".into(), repeating).await.unwrap();
        let earlier = s
            .clone()
            .execute("pm".into(), command(None, Some("20991214T000000Z"), None))
            .await
            .unwrap();
        let list = s
            .clone()
            .execute("pm".into(), ScheduleCall::List)
            .await
            .unwrap();

        let summary = |v: &Value| {
            let mut row = v.clone();
            assert_eq!(
                row.as_object_mut().unwrap().remove("prompt").unwrap(),
                "  verify\n"
            );

            row
        };

        assert_eq!(list["schedules"], json!([summary(&earlier), summary(&old)]));

        let live = workspace_snapshot(&s.store, "a").unwrap();
        let last = &live["schedules"][1];
        assert!(last.get("rrule").is_none() && last.get("dtstart").is_none());
        assert!(last.get("prompt").is_none());
        assert_eq!(last["timeZone"], "Asia/Seoul");
        assert_eq!(last["startLocal"], "2099-12-15T09:00");
        assert_eq!(last["recurrence"]["count"], 2);

        let old_id = old["scheduleId"].as_str().unwrap();
        let new = s
            .clone()
            .execute(
                "pm".into(),
                command(Some(old_id), Some("20991217T000000Z"), None),
            )
            .await
            .unwrap();
        assert!(new.get("rrule").is_none());
        assert!(new["recurrence"].is_null());
        let list = s.execute("pm".into(), ScheduleCall::List).await.unwrap();
        assert_eq!(list["schedules"], json!([summary(&earlier), summary(&new)]));
    }

    #[tokio::test]
    async fn a_failed_insert_rolls_back_retirement_and_losing_a_receipt_does_not_reopen_a_run() {
        let s = service();
        let saved = s
            .clone()
            .execute("pm".into(), command(None, Some("20990101T000000Z"), None))
            .await
            .unwrap();
        let id = saved["scheduleId"].as_str().unwrap();
        let original = row(&s, id);
        let at = original.next_run_at.unwrap();

        let result = s.store.transaction(|t| {
            assert!(t.advance_schedule(id, at, None)?);
            t.insert_schedule(&original)
        });
        assert!(result.is_err());
        assert_eq!(row(&s, id), original);

        let mut wrong = original.clone();
        wrong.rrule = Some("FREQ=UNKNOWN".into());
        assert!(s.claim(&wrong, "pm", || at).is_err());
        assert_eq!(row(&s, id), original);

        let before = std::cell::Cell::new(at);
        assert!(
            s.claim(&original, "pm", || before.replace(at - 1))
                .unwrap()
                .is_none()
        );

        assert!(s.claim(&original, "pm", || at).unwrap().is_some());
        assert!(s.claim(&row(&s, id), "pm", || at).unwrap().is_none());
        assert!(s.due(at + 60_000).unwrap().is_empty());
        assert_eq!(history(&s.store, "a", None).unwrap()["runs"], json!([]));
    }

    #[tokio::test]
    async fn replacements_keep_remaining_count_and_cancel_only_current_owned_ids() {
        let s = service();
        let create = command(
            None,
            Some("20991215T090000Z"),
            Some("FREQ=DAILY;INTERVAL=3;COUNT=3"),
        );
        assert!(
            s.clone()
                .execute("regular".into(), create.clone())
                .await
                .is_err()
        );

        let saved = s.clone().execute("pm".into(), create).await.unwrap();
        let id = saved["scheduleId"].as_str().unwrap();
        let original = row(&s, id);
        let first = original.next_run_at.unwrap();

        assert!(s.due(first - 1).unwrap().is_empty());
        assert_eq!(s.due(first).unwrap().len(), 1);
        assert!(s.claim(&original, "pm", || first - 1).unwrap().is_none());
        assert!(s.claim(&original, "review", || first).unwrap().is_none());
        let cancel = ScheduleCall::Cancel(id.to_owned());
        assert!(
            s.clone()
                .execute("review".into(), cancel.clone())
                .await
                .is_err()
        );
        let invalid = command(Some(id), Some("20991216T090000Z"), Some("FREQ=INVALID"));
        assert!(s.clone().execute("pm".into(), invalid).await.is_err());
        assert_eq!(row(&s, id), original);

        assert!(s.claim(&original, "pm", || first).unwrap().is_some());
        assert!(s.claim(&original, "pm", || first).unwrap().is_none());
        let second = row(&s, id);
        assert_eq!(second.next_run_at, Some(first + 3 * 86_400_000));

        let change = command(Some(id), None, None);
        assert!(
            s.clone()
                .execute("review".into(), change.clone())
                .await
                .is_err()
        );
        let next = s.clone().execute("pm".into(), change).await.unwrap();
        let new_id = next["scheduleId"].as_str().unwrap();
        assert_ne!(new_id, id);
        assert_eq!(next["nextRunAt"], "2099-12-18T09:00:00Z");
        assert_eq!(next["dtstart"], saved["dtstart"]);
        assert_eq!(next["rrule"], saved["rrule"]);

        assert!(
            s.claim(&second, "pm", || second.next_run_at.unwrap())
                .unwrap()
                .is_none()
        );
        assert!(s.clone().execute("pm".into(), cancel).await.is_err());

        let replacement = row(&s, new_id);
        assert!(
            s.claim(&replacement, "pm", || first + 6 * 86_400_000)
                .unwrap()
                .is_some()
        );
        assert_eq!(row(&s, new_id).next_run_at, None);

        let replace_ended = command(Some(new_id), None, None);
        assert_eq!(
            s.clone()
                .execute("pm".into(), replace_ended)
                .await
                .unwrap_err(),
            ENDED
        );
        assert_eq!(
            workspace_snapshot(&s.store, "a").unwrap()["schedules"],
            json!([])
        );
    }

    #[tokio::test]
    async fn independent_receipts_use_the_original_settings_and_tie_break_across_pages() {
        let s = service();
        let create = command(None, Some("20990101T000000Z"), None);
        let saved = s
            .clone()
            .execute("pm".into(), create.clone())
            .await
            .unwrap();
        let other = s.clone().execute("review".into(), create).await.unwrap();
        let id = saved["scheduleId"].as_str().unwrap();
        let first = row(&s, id);
        let at = first.next_run_at.unwrap();
        assert!(saved.get("rrule").is_none());

        let replacement = s
            .clone()
            .execute(
                "pm".into(),
                command(Some(id), Some("20990201T000000Z"), None),
            )
            .await
            .unwrap();
        let remaining = replacement["scheduleId"].as_str().unwrap();
        s.clone()
            .execute("pm".into(), ScheduleCall::Cancel(remaining.into()))
            .await
            .unwrap();
        assert!(s.claim(&first, "pm", || at).unwrap().is_none());

        for i in 0..=21 {
            let (_bot, schedule) = if i == 0 {
                ("b", other["scheduleId"].as_str().unwrap())
            } else {
                ("a", id)
            };
            let receipt = BotScheduleRun {
                run_id: Uuid::from_u128(i).to_string(),
                schedule_id: schedule.into(),
                scheduled_at: at,
                attempted_at: at + 1000,
                result: "accepted".into(),
                reason: None,
            };
            s.record(&receipt).unwrap();
            if i == 1 {
                assert!(s.record(&receipt).is_err());
            }
        }
        assert!(
            s.store
                .read(|t| t.current_schedules("a"))
                .unwrap()
                .is_empty()
        );

        let page = history(&s.store, "a", None).unwrap();
        assert_eq!(page["runs"].as_array().unwrap().len(), 20);
        assert_eq!(page["runs"][0]["runId"], Uuid::from_u128(21).to_string());
        let key = page["nextCursor"].as_str().unwrap();
        assert!(history(&s.store, "b", Some(key)).is_err());
        assert!(history(&s.store, "a", Some("bad")).is_err());
        let end = history(&s.store, "a", Some(key)).unwrap();
        assert!(end["nextCursor"].is_null());
        assert_eq!(end["runs"].as_array().unwrap().len(), 1);
        let schedule = &end["runs"][0]["schedule"];
        assert_eq!(schedule["name"], "Original");
        assert!(schedule.get("prompt").is_none());
        assert!(schedule.get("nextRunAt").is_none());
        assert_eq!(
            history(&s.store, "b", None).unwrap()["runs"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[tokio::test]
    async fn only_one_claim_wins_and_time_spent_waiting_does_not_create_a_second_run() {
        let s = service();
        let result = s
            .clone()
            .execute(
                "pm".into(),
                command(
                    None,
                    Some("20990101T090000Z"),
                    Some("FREQ=MINUTELY;INTERVAL=20"),
                ),
            )
            .await
            .unwrap();

        let row = row(&s, result["scheduleId"].as_str().unwrap());
        let scheduled = row.next_run_at.unwrap();
        let late = scheduled + 113 * 60_000;
        let clock = std::cell::Cell::new(scheduled);
        assert!(
            s.claim(&row, "pm", || clock.replace(late))
                .unwrap()
                .is_some()
        );
        let (next, _) = s.due(late + 7 * 60_000).unwrap().pop().unwrap();
        assert_eq!(next.next_run_at, Some(scheduled + 120 * 60_000));

        let results = std::thread::scope(|scope| {
            let run = || {
                s.claim(&next, "pm", || next.next_run_at.unwrap())
                    .unwrap()
                    .is_some()
            };
            let first = scope.spawn(run);
            let second = scope.spawn(run);
            [first.join().unwrap(), second.join().unwrap()]
        });
        assert_ne!(results[0], results[1]);
        assert_eq!(history(&s.store, "a", None).unwrap()["runs"], json!([]));
    }

    #[tokio::test]
    async fn transfer_moves_versions_and_inflight_receipts() {
        let s = service();
        let create = async |previous: Option<&str>| {
            s.clone()
                .execute(
                    "pm".into(),
                    command(previous, Some("20990101T000000Z"), Some("FREQ=DAILY")),
                )
                .await
                .unwrap()["scheduleId"]
                .as_str()
                .unwrap()
                .to_owned()
        };

        let old = create(None).await;
        let current = create(Some(&old)).await;
        let other = create(None).await;

        let transfer = async |items: Vec<(&str, &str)>| {
            s.clone()
                .execute(
                    "pm".into(),
                    ScheduleCall::Transfer(
                        items
                            .into_iter()
                            .map(|(id, to)| (id.to_owned(), to.to_owned()))
                            .collect(),
                    ),
                )
                .await
        };

        assert!(transfer(vec![(&current, "b")]).await.is_err());
        s.store
            .transaction(|t| {
                t.change_workspace("b", "a")?;
                t.insert_managed_task(&ManagedTask::new("third", RunBy::Codex, None, None, None))?;
                t.register_bot("c", "third", "a")?;
                Ok(())
            })
            .unwrap();

        let single = create(None).await;
        s.store
            .transaction(|t| t.set_task_subscription("a", "regular", true))
            .unwrap();

        transfer(vec![(&single, "b")]).await.unwrap();
        assert_eq!(row(&s, &single).bot_id, "b");
        assert_eq!(
            s.store.read(|t| t.subscribed_bots("regular")).unwrap(),
            HashSet::from(["a".to_owned()])
        );

        for invalid in [&current, &old, &single, "missing"] {
            assert!(
                transfer(vec![(&current, "b"), (invalid, "c")])
                    .await
                    .is_err()
            );
            assert_eq!(row(&s, &current).bot_id, "a");
        }
        assert!(transfer(vec![(&current, "a")]).await.is_err());

        let before = row(&s, &current);
        let stale = row(&s, &other);
        let now = before.next_run_at.unwrap();
        assert!(s.claim(&before, "pm", || now).unwrap().is_some());
        let claimed = row(&s, &current);

        transfer(vec![(&current, "b"), (&other, "c")])
            .await
            .unwrap();

        assert_eq!(row(&s, &old).bot_id, "b");
        assert_eq!(
            row(&s, &current),
            BotSchedule {
                bot_id: "b".into(),
                ..claimed
            }
        );

        assert!(s.claim(&stale, "pm", || now).unwrap().is_none());
        assert!(
            s.claim(&row(&s, &other), "third", || now)
                .unwrap()
                .is_some()
        );

        let receipt = BotScheduleRun {
            run_id: "inflight".into(),
            schedule_id: current.clone(),
            scheduled_at: now,
            attempted_at: now,
            result: "accepted".into(),
            reason: None,
        };
        s.record(&receipt).unwrap();

        s.store
            .transaction(|t| {
                t.remove_bot_schedules("a")?;
                t.delete_bot("a")?;
                let runs = t.schedule_runs(std::slice::from_ref(&current), None, 20)?;
                assert_eq!(runs.len(), 1);
                assert_eq!(runs[0].run_id, receipt.run_id);
                Ok(())
            })
            .unwrap();

        assert_eq!(
            detail(&s.store, Reader::Bot("b"), &old).unwrap()["nextScheduleId"],
            current
        );
        assert_eq!(
            detail(&s.store, Reader::Bot("b"), &current).unwrap()["previousScheduleId"],
            old
        );
    }
}
