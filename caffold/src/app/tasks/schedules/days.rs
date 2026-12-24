//! What schedules did and will still do, counted by day. The browser says when each of its days
//! starts, because only it knows the device's time zone.
use super::{error, instant, recurrence::Timing};
use crate::{
    app::error::ApiError,
    task_store::{BotSchedule, BotScheduleRun, TaskStore, TaskStoreError, TaskStoreTables},
};
use chrono::DateTime;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashSet, btree_map::Entry};

/// Six weeks of a month grid, and a day for a clock change inside them.
const LONGEST: i64 = 43 * 24 * 60 * 60 * 1000;

/// The start of each day in order, then the end of the last one.
pub(in crate::app::tasks) struct Days(Vec<i64>);

impl Days {
    pub(in crate::app::tasks) fn parse(raw: &str) -> Result<Self, ApiError> {
        let edges = raw
            .split(',')
            .map(|at| DateTime::parse_from_rfc3339(at).map(|at| at.timestamp_millis()))
            .collect::<Result<Vec<_>, _>>()
            .unwrap_or_default();

        match (edges.first(), edges.last()) {
            (Some(from), Some(to))
                if from < to && to - from <= LONGEST && edges.is_sorted_by(|a, b| a < b) =>
            {
                Ok(Self(edges))
            }
            _ => Err(ApiError::BadRequest {
                code: "invalid_schedule_days",
                message: "List when each day starts and the last one ends, up to 43 days.".into(),
            }),
        }
    }

    fn from(&self) -> i64 {
        self.0[0]
    }

    fn to(&self) -> i64 {
        self.0[self.0.len() - 1]
    }

    fn contains(&self, at: i64) -> bool {
        (self.from()..self.to()).contains(&at)
    }

    /// What each day holds, by schedule. Occurrences come in order.
    fn tally<'a>(&self, occurrences: impl Iterator<Item = Occurrence<'a>>) -> Vec<Tallies<'a>> {
        let mut days = Vec::from_iter(self.0[1..].iter().map(|_| Tallies::new()));
        for Occurrence {
            schedule,
            at,
            result,
        } in occurrences
        {
            let day = self.0.partition_point(|start| *start <= at) - 1;
            let tally = days[day].entry(schedule).or_insert(Tally {
                first: at,
                last: at,
                count: 0,
                rejected: 0,
                unconfirmed: 0,
            });
            tally.last = at;
            tally.count += 1;
            match result {
                Some("rejected") => tally.rejected += 1,
                Some("unconfirmed") => tally.unconfirmed += 1,
                _ => {}
            }
        }
        days
    }
}

struct Occurrence<'a> {
    schedule: &'a str,
    at: i64,
    /// None while it is still ahead.
    result: Option<&'a str>,
}

type Tallies<'a> = BTreeMap<&'a str, Tally>;

/// What one schedule has in one day.
struct Tally {
    first: i64,
    last: i64,
    count: usize,
    rejected: usize,
    unconfirmed: usize,
}

fn reservations(tallies: &Tallies<'_>) -> Vec<Value> {
    tallies
        .iter()
        .map(|(id, tally)| {
            json!({
                "scheduleId": id, "firstAt": instant(tally.first), "lastAt": instant(tally.last),
                "count": tally.count,
            })
        })
        .collect()
}

fn receipts(tallies: &Tallies<'_>) -> Vec<Value> {
    tallies
        .iter()
        .map(|(id, tally)| {
            json!({
                "scheduleId": id, "firstAt": instant(tally.first), "lastAt": instant(tally.last),
                "count": tally.count, "rejected": tally.rejected,
                "unconfirmed": tally.unconfirmed,
            })
        })
        .collect()
}

/// Every bot, or only `bot`. `botIds` are those with any schedule, ended ones included, whichever
/// days are asked for.
pub(in crate::app::tasks) fn calendar(
    store: &TaskStore,
    bot: Option<&str>,
    days: &Days,
    now: i64,
) -> Result<Value, ApiError> {
    // One read holds both sides. A claim advances the schedule before its receipt is saved, so an
    // occurrence is never both ahead and received here.
    let (current, scheduled, received) = store
        .read(|t| {
            let bots = match bot {
                None => t.managed_bots()?,
                Some(id) => match t.managed_bot(id)? {
                    Some(bot) => vec![bot],
                    None => return Ok(None),
                },
            };
            let bots = HashSet::from_iter(bots.into_iter().map(|bot| bot.bot_id));

            let mut current = Vec::new();
            let mut scheduled = BTreeSet::new();
            for bot in &bots {
                current.extend(t.current_schedules(bot)?);
                if !t.schedule_ids(bot)?.is_empty() {
                    scheduled.insert(bot.clone());
                }
            }
            let received = Received::read(t, &bots, days)?;
            Ok(Some((current, scheduled, received)))
        })
        .map_err(|e| ApiError::Internal(error(e)))?
        .ok_or_else(bot_not_found)?;

    let ahead = Vec::from_iter(
        current
            .iter()
            .map(|row| (row, remaining(row, days, now)))
            .filter(|(_, at)| !at.is_empty()),
    );
    let reserved = days.tally(ahead.iter().flat_map(|(row, at)| {
        at.iter().map(|at| Occurrence {
            schedule: &row.schedule_id,
            at: *at,
            result: None,
        })
    }));
    let named = received
        .sources
        .values()
        .chain(ahead.iter().map(|(row, _)| *row));

    Ok(json!({
        "schedules": names(named),
        "days": received
            .tally(days)
            .iter()
            .zip(&reserved)
            .map(|(runs, ahead)| json!({
                "runs": receipts(runs), "reservations": reservations(ahead),
            }))
            .collect::<Vec<_>>(),
        "botIds": scheduled,
    }))
}

/// The runs of one bot, and when it last ran before these days.
pub(in crate::app::tasks) fn history(
    store: &TaskStore,
    bot: &str,
    days: &Days,
) -> Result<Value, ApiError> {
    let (received, earlier) = store
        .read(|t| {
            if t.managed_bot(bot)?.is_none() {
                return Ok(None);
            }
            let received = Received::read(t, &HashSet::from([bot.to_owned()]), days)?;
            let ids = t.schedule_ids(bot)?;
            let earlier = t.schedule_runs(&ids, Some((days.from(), "")), 1)?.pop();
            Ok(Some((received, earlier)))
        })
        .map_err(|e| ApiError::Internal(error(e)))?
        .ok_or_else(bot_not_found)?;

    Ok(json!({
        "schedules": names(received.sources.values()),
        "days": received
            .tally(days)
            .iter()
            .map(|runs| json!({ "runs": receipts(runs) }))
            .collect::<Vec<_>>(),
        "earlierAt": earlier.map(|run| instant(run.attempted_at)),
    }))
}

/// At most `limit` runs of one schedule: those not accepted, then the rest, each from the latest.
pub(in crate::app::tasks) fn runs(
    store: &TaskStore,
    bot: &str,
    schedule: &str,
    days: &Days,
    limit: usize,
) -> Result<Value, ApiError> {
    let mut runs = store
        .read(|t| {
            if t.schedule(schedule)?.is_none_or(|row| row.bot_id != bot) {
                return Ok(None);
            }
            t.schedule_runs_between(days.from(), days.to()).map(Some)
        })
        .map_err(|e| ApiError::Internal(error(e)))?
        .ok_or_else(|| ApiError::NotFound {
            code: "schedule_not_found",
            message: "Schedule not found.".into(),
        })?;

    runs.retain(|run| run.schedule_id == schedule);
    runs.reverse();
    runs.sort_by_key(|run| run.result == "accepted");
    let more = runs.len() > limit;

    Ok(json!({
        "runs": runs
            .into_iter()
            .take(limit)
            .map(|run| json!({
                "runId": run.run_id, "scheduledAt": instant(run.scheduled_at),
                "attemptedAt": instant(run.attempted_at),
                "result": run.result, "reason": run.reason,
            }))
            .collect::<Vec<_>>(),
        "more": more,
    }))
}

struct Received {
    runs: Vec<BotScheduleRun>,
    /// The schedule each run names, ended versions included.
    sources: BTreeMap<String, BotSchedule>,
}

impl Received {
    fn read(
        t: &mut TaskStoreTables<'_>,
        bots: &HashSet<String>,
        days: &Days,
    ) -> Result<Self, TaskStoreError> {
        let mut runs = Vec::new();
        let mut sources = BTreeMap::new();
        let mut others = HashSet::new();
        for run in t.schedule_runs_between(days.from(), days.to())? {
            if others.contains(&run.schedule_id) {
                continue;
            }
            if let Entry::Vacant(entry) = sources.entry(run.schedule_id.clone()) {
                match t.schedule(&run.schedule_id)? {
                    Some(row) if bots.contains(&row.bot_id) => {
                        entry.insert(row);
                    }
                    _ => {
                        others.insert(run.schedule_id);
                        continue;
                    }
                }
            }
            runs.push(run);
        }
        Ok(Self { runs, sources })
    }

    fn tally(&self, days: &Days) -> Vec<Tallies<'_>> {
        days.tally(self.runs.iter().map(|run| Occurrence {
            schedule: &run.schedule_id,
            at: run.attempted_at,
            result: Some(&run.result),
        }))
    }
}

fn names<'a>(schedules: impl Iterator<Item = &'a BotSchedule>) -> Vec<Value> {
    schedules
        .map(|row| (&row.schedule_id, row))
        .collect::<BTreeMap<_, _>>()
        .into_values()
        .map(|row| json!({"scheduleId":row.schedule_id,"botId":row.bot_id,"name":row.name}))
        .collect()
}

/// The stored next occurrence stays even when it is overdue. The ones a claim would skip on the
/// way to now do not appear.
fn remaining(row: &BotSchedule, days: &Days, now: i64) -> Vec<i64> {
    let Some(next) = row.next_run_at else {
        return Vec::new();
    };
    let mut at = Vec::from_iter(days.contains(next).then_some(next));
    let after = next.max(now).max(days.from() - 1);
    match Timing::parse(&row.dtstart, row.rrule.as_deref())
        .and_then(|timing| timing.between(after, days.to()))
    {
        Ok(later) => at.extend(later),
        Err(reason) => eprintln!(
            "Calendar shows only the next run of schedule {}: {reason}",
            row.schedule_id
        ),
    }
    at
}

fn bot_not_found() -> ApiError {
    ApiError::NotFound {
        code: "bot_not_found",
        message: "Bot not found.".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        app::tasks::{live::TaskListEvents, schedules::Schedules},
        task_store::{ManagedTask, RunBy},
    };

    fn ms(s: &str) -> i64 {
        chrono::DateTime::parse_from_rfc3339(s)
            .unwrap()
            .timestamp_millis()
    }

    fn store() -> TaskStore {
        let store = TaskStore::memory().unwrap();
        store
            .transaction(|t| {
                for (bot, task) in [("a", "pm"), ("b", "review")] {
                    t.insert_managed_task(&ManagedTask::new(task, RunBy::Codex, None, None, None))?;
                    t.insert_bot(bot, task)?;
                }
                Ok(())
            })
            .unwrap();
        store
    }

    fn schedule(id: &str, bot: &str, rrule: Option<&str>, next: Option<&str>) -> BotSchedule {
        BotSchedule {
            schedule_id: id.into(),
            bot_id: bot.into(),
            name: format!("{id} name"),
            prompt: "Check it".into(),
            dtstart: "20261201T090000Z".into(),
            rrule: rrule.map(str::to_owned),
            next_run_at: next.map(ms),
            issue_id: None,
            previous_schedule_id: None,
        }
    }

    fn run(id: &str, schedule: &str, scheduled: &str, attempted: &str) -> BotScheduleRun {
        BotScheduleRun {
            run_id: id.into(),
            schedule_id: schedule.into(),
            scheduled_at: ms(scheduled),
            attempted_at: ms(attempted),
            result: "accepted".into(),
            reason: None,
        }
    }

    fn save(store: &TaskStore, schedules: &[BotSchedule], runs: &[BotScheduleRun]) {
        store
            .transaction(|t| {
                for row in schedules {
                    t.insert_schedule(row)?;
                }
                for row in runs {
                    t.insert_schedule_run(row)?;
                }
                Ok(())
            })
            .unwrap();
    }

    const DECEMBER: &str = "2026-12-01T00:00:00Z,2027-01-01T00:00:00Z";
    /// Three days in Seoul.
    const SEOUL: &str = "2026-12-23T00:00:00+09:00,2026-12-24T00:00:00+09:00,\
                         2026-12-25T00:00:00+09:00,2026-12-26T00:00:00+09:00";

    fn read(store: &TaskStore, bot: Option<&str>, days: &str, now: &str) -> Value {
        calendar(store, bot, &Days::parse(days).unwrap(), ms(now)).unwrap()
    }

    fn ids(view: &Value, day: usize, list: &str) -> Vec<String> {
        let rows = view["days"][day][list].as_array().unwrap();
        rows.iter()
            .map(|row| row["scheduleId"].as_str().unwrap().to_owned())
            .collect()
    }

    #[test]
    fn days_follow_each_other_for_up_to_43_of_them() {
        for days in [
            DECEMBER,
            SEOUL,
            "2026-11-29T00:00:00.000Z,2027-01-11T00:00:00.000Z",
        ] {
            assert!(Days::parse(days).is_ok(), "{days}");
        }
        for days in [
            "",
            "2026-12-01T00:00:00Z",
            "2026-12-01,2026-12-02",
            "2026-12-01T00:00:00Z,2026-12-01T00:00:00Z",
            "2026-12-01T00:00:00Z,2026-12-03T00:00:00Z,2026-12-02T00:00:00Z",
            "2026-12-01T00:00:00Z,2026-12-03T00:00:00Z,2026-12-02T00:00:00Z,2026-12-04T00:00:00Z",
            "2026-11-29T00:00:00.000Z,2027-01-11T00:00:00.001Z",
        ] {
            assert!(Days::parse(days).is_err(), "{days}");
        }
    }

    #[test]
    fn a_run_counts_on_the_day_it_was_attempted() {
        let store = store();
        let at = "2026-12-23T14:58:00Z";
        save(
            &store,
            &[schedule("nightly", "a", None, None)],
            &[
                run("before", "nightly", at, "2026-12-22T14:59:59.999Z"),
                run("first", "nightly", at, "2026-12-22T15:00:00Z"),
                run("last", "nightly", at, "2026-12-23T14:59:59.999Z"),
                run("late", "nightly", at, "2026-12-23T15:03:00Z"),
                run("after", "nightly", at, "2026-12-25T15:00:00Z"),
            ],
        );

        let view = read(&store, None, SEOUL, "2027-02-01T00:00:00Z");

        assert_eq!(
            view,
            json!({
                "schedules": [{"scheduleId":"nightly","botId":"a","name":"nightly name"}],
                "botIds": ["a"],
                "days": [
                    {"reservations":[],"runs":[{
                        "scheduleId":"nightly","count":2,"rejected":0,"unconfirmed":0,
                        "firstAt":"2026-12-22T15:00:00Z","lastAt":"2026-12-23T14:59:59.999Z",
                    }]},
                    {"reservations":[],"runs":[{
                        "scheduleId":"nightly","count":1,"rejected":0,"unconfirmed":0,
                        "firstAt":"2026-12-23T15:03:00Z","lastAt":"2026-12-23T15:03:00Z",
                    }]},
                    {"reservations":[],"runs":[]},
                ],
            })
        );
    }

    #[test]
    fn a_schedule_is_one_entry_a_day_however_often_it_runs() {
        let store = store();
        let mut rejected = run("2", "busy", "2026-12-23T16:00:00Z", "2026-12-23T16:00:00Z");
        rejected.result = "rejected".into();
        let mut unconfirmed = run("3", "busy", "2026-12-23T17:00:00Z", "2026-12-23T17:00:00Z");
        unconfirmed.result = "unconfirmed".into();
        save(
            &store,
            &[
                schedule(
                    "busy",
                    "a",
                    Some("FREQ=MINUTELY"),
                    Some("2026-12-24T03:00:00Z"),
                ),
                schedule("once", "a", None, Some("2026-12-24T04:00:00Z")),
            ],
            &[
                run("1", "busy", "2026-12-23T15:00:00Z", "2026-12-23T15:00:00Z"),
                rejected,
                unconfirmed,
            ],
        );

        let view = read(&store, None, SEOUL, "2026-12-24T02:59:30Z");

        assert_eq!(ids(&view, 0, "reservations"), Vec::<String>::new());
        assert_eq!(
            view["days"][1],
            json!({
                "runs": [{
                    "scheduleId":"busy","count":3,"rejected":1,"unconfirmed":1,
                    "firstAt":"2026-12-23T15:00:00Z","lastAt":"2026-12-23T17:00:00Z",
                }],
                "reservations": [
                    {
                        "scheduleId":"busy","count":12 * 60,
                        "firstAt":"2026-12-24T03:00:00Z","lastAt":"2026-12-24T14:59:00Z",
                    },
                    {
                        "scheduleId":"once","count":1,
                        "firstAt":"2026-12-24T04:00:00Z","lastAt":"2026-12-24T04:00:00Z",
                    },
                ],
            })
        );
        assert_eq!(view["days"][2]["reservations"][0]["count"], 24 * 60);
    }

    #[test]
    fn an_overdue_run_stays_ahead_without_the_ones_a_claim_would_skip() {
        let store = store();
        let rule = Some("FREQ=DAILY;UNTIL=20261226T090000Z");
        save(
            &store,
            &[
                schedule("overdue", "a", rule, Some("2026-12-20T09:00:00Z")),
                schedule("once", "a", None, Some("2026-12-21T09:00:00Z")),
                schedule("later", "a", rule, Some("2026-12-25T09:00:00Z")),
                schedule("next-month", "a", None, Some("2027-01-01T00:00:00Z")),
            ],
            &[],
        );

        let view = read(&store, None, DECEMBER, "2026-12-24T09:00:00Z");

        assert_eq!(
            view["days"][0]["reservations"],
            json!([
                {
                    "scheduleId":"later","count":2,
                    "firstAt":"2026-12-25T09:00:00Z","lastAt":"2026-12-26T09:00:00Z",
                },
                {
                    "scheduleId":"once","count":1,
                    "firstAt":"2026-12-21T09:00:00Z","lastAt":"2026-12-21T09:00:00Z",
                },
                {
                    "scheduleId":"overdue","count":3,
                    "firstAt":"2026-12-20T09:00:00Z","lastAt":"2026-12-26T09:00:00Z",
                },
            ])
        );
        let named = view["schedules"].as_array().unwrap();
        assert!(named.iter().all(|row| row["scheduleId"] != "next-month"));
    }

    #[test]
    fn a_run_moves_from_ahead_to_received_and_is_never_both() {
        let store = store();
        let rule = Some("FREQ=DAILY;COUNT=2");
        let row = schedule("daily", "a", rule, Some("2026-12-01T09:00:00Z"));
        save(&store, std::slice::from_ref(&row), &[]);
        let service = Schedules::new(store.clone(), TaskListEvents::new());
        let now = "2026-12-01T09:07:00Z";
        let second = json!([{
            "scheduleId":"daily","count":1,
            "firstAt":"2026-12-02T09:00:00Z","lastAt":"2026-12-02T09:00:00Z",
        }]);

        service.claim(&row, "pm", || ms(now)).unwrap().unwrap();
        let claimed = &read(&store, None, DECEMBER, now)["days"][0];
        assert_eq!(claimed["reservations"], second);
        assert_eq!(claimed["runs"], json!([]));

        service
            .record(&run("first", "daily", "2026-12-01T09:00:00Z", now))
            .unwrap();
        let recorded = &read(&store, None, DECEMBER, now)["days"][0];
        assert_eq!(recorded["reservations"], second);
        assert_eq!(recorded["runs"][0]["count"], 1);
    }

    #[test]
    fn receipts_of_ended_and_transferred_versions_follow_their_current_bot() {
        let store = store();
        let at = "2026-12-02T09:00:00Z";
        let next = Some("2026-12-30T09:00:00Z");
        save(
            &store,
            &[
                schedule("ended", "a", None, None),
                schedule("moved", "a", None, None),
                schedule("others", "b", Some("FREQ=DAILY"), next),
            ],
            &[
                run("1", "ended", at, at),
                run("2", "moved", at, at),
                run("3", "others", at, at),
                run("4", "others", at, at),
                run("5", "deleted", at, at),
            ],
        );
        store
            .transaction(|t| t.transfer_schedule("moved", "b"))
            .unwrap();

        let of = |bot| read(&store, bot, DECEMBER, at);
        assert_eq!(ids(&of(Some("a")), 0, "runs"), ["ended"]);
        assert_eq!(of(Some("a"))["days"][0]["reservations"], json!([]));
        assert_eq!(ids(&of(Some("b")), 0, "runs"), ["moved", "others"]);
        assert_eq!(ids(&of(None), 0, "runs"), ["ended", "moved", "others"]);
        assert_eq!(of(None)["botIds"], json!(["a", "b"]));

        let days = Days::parse(DECEMBER).unwrap();
        for answer in [
            calendar(&store, Some("missing"), &days, ms(at)),
            history(&store, "missing", &days),
        ] {
            assert!(matches!(
                answer,
                Err(ApiError::NotFound {
                    code: "bot_not_found",
                    ..
                })
            ));
        }
    }

    #[test]
    fn a_bot_is_listed_while_it_has_any_schedule_whichever_days_are_asked_for() {
        let store = store();
        let listed = |bot| read(&store, bot, DECEMBER, "2026-12-02T09:00:00Z")["botIds"].clone();
        assert_eq!(listed(None), json!([]));

        save(&store, &[schedule("ended", "a", None, None)], &[]);
        assert_eq!(listed(None), json!(["a"]));
        assert_eq!(listed(Some("b")), json!([]));

        store
            .transaction(|t| t.transfer_schedule("ended", "b"))
            .unwrap();
        assert_eq!(listed(None), json!(["b"]));
    }

    #[test]
    fn a_schedule_that_cannot_be_calculated_keeps_its_next_run_and_hides_no_other() {
        let store = store();
        let next = Some("2026-12-30T09:00:00Z");
        save(
            &store,
            &[
                schedule("broken", "a", Some("FREQ=UNKNOWN"), next),
                schedule("daily", "a", Some("FREQ=DAILY"), next),
            ],
            &[],
        );

        let view = read(&store, None, DECEMBER, "2026-12-24T00:00:00Z");

        let ahead = &view["days"][0]["reservations"];
        assert_eq!(ids(&view, 0, "reservations"), ["broken", "daily"]);
        assert_eq!(
            (&ahead[0]["count"], &ahead[1]["count"]),
            (&json!(1), &json!(2))
        );
    }

    #[test]
    fn history_says_when_the_bot_last_ran_before_its_days() {
        let store = store();
        let (old, start) = ("2026-10-01T09:00:00Z", "2026-12-22T15:00:00Z");
        save(
            &store,
            &[
                schedule(
                    "daily",
                    "a",
                    Some("FREQ=DAILY"),
                    Some("2026-12-24T09:00:00Z"),
                ),
                schedule("others", "b", None, None),
            ],
            &[
                run("1", "daily", old, old),
                run("2", "daily", start, start),
                run(
                    "3",
                    "others",
                    "2026-12-01T09:00:00Z",
                    "2026-12-01T09:00:00Z",
                ),
            ],
        );
        let of = |days| history(&store, "a", &Days::parse(days).unwrap()).unwrap();

        assert_eq!(
            of(SEOUL),
            json!({
                "schedules": [{"scheduleId":"daily","botId":"a","name":"daily name"}],
                "days": [
                    {"runs":[{
                        "scheduleId":"daily","count":1,"rejected":0,"unconfirmed":0,
                        "firstAt":start,"lastAt":start,
                    }]},
                    {"runs":[]},
                    {"runs":[]},
                ],
                "earlierAt": old,
            })
        );
        let oldest = of("2026-10-01T00:00:00Z,2026-10-02T00:00:00Z");
        assert_eq!(oldest["earlierAt"], Value::Null);
    }

    #[test]
    fn runs_not_accepted_come_first_and_the_rest_from_the_latest() {
        let store = store();
        let at = |hour: u32| format!("2026-12-23T{hour:02}:00:00Z");
        let mut rows = Vec::from_iter((1..=5).map(|hour| {
            let mut row = run(&hour.to_string(), "daily", &at(hour), &at(hour));
            if hour == 2 {
                row.result = "rejected".into();
                row.reason = Some("Offline".into());
            }
            row
        }));
        rows.push(run("other", "others", &at(3), &at(3)));
        rows.push(run("outside", "daily", &at(16), &at(16)));
        save(
            &store,
            &[
                schedule("daily", "a", None, None),
                schedule("others", "a", None, None),
            ],
            &rows,
        );
        let days = Days::parse("2026-12-23T00:00:00+09:00,2026-12-24T00:00:00+09:00").unwrap();
        let of = |limit| runs(&store, "a", "daily", &days, limit).unwrap();
        let order = |view: &Value| {
            let rows = view["runs"].as_array().unwrap();
            Vec::from_iter(
                rows.iter()
                    .map(|row| row["runId"].as_str().unwrap().to_owned()),
            )
        };

        let first = of(3);
        assert_eq!(order(&first), ["2", "5", "4"]);
        assert_eq!(first["more"], true);
        assert_eq!(
            first["runs"][0],
            json!({
                "runId":"2","scheduledAt":at(2),"attemptedAt":at(2),
                "result":"rejected","reason":"Offline",
            })
        );

        let all = of(5);
        assert_eq!(order(&all), ["2", "5", "4", "3", "1"]);
        assert_eq!(all["more"], false);

        for (bot, id) in [("b", "daily"), ("a", "missing")] {
            assert!(matches!(
                runs(&store, bot, id, &days, 1),
                Err(ApiError::NotFound {
                    code: "schedule_not_found",
                    ..
                })
            ));
        }
    }
}
