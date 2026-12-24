//! Interpret the stored pair once on the server. Never anchor a recurrence on its last run.
use super::instant;
use occur::{
    builder::{Freq, Rule, Until},
    options::{Compat, DtstartPolicy, Options},
    sets::{RecurrenceSet, Stamp, parse_dtstart},
    spec::range::max_instant,
};
use serde_json::{Value, json};

pub(super) struct Timing {
    start: Stamp,
    rule: Option<Rule>,
    pub(super) zone: String,
    first: i64,
}

impl Timing {
    pub(super) fn parse(dtstart: &str, rrule: Option<&str>) -> Result<Self, String> {
        if dtstart.contains(['\r', '\n', ';'])
            || !(dtstart.starts_with("TZID=") || dtstart.ends_with('Z'))
        {
            return Err(
                "dtstart must be a single TZID=Area/City:YYYYMMDDTHHMM00 or YYYYMMDDTHHMM00Z."
                    .into(),
            );
        }
        let start = parse_dtstart(dtstart).map_err(|e| format!("Invalid dtstart: {e}"))?;
        if !start.kind().is_absolute() || start.civil().second() != 0 {
            return Err("dtstart requires a time zone and 00 seconds.".into());
        }
        let occurrence = start
            .to_occurrence()
            .map_err(|e| format!("Cannot resolve dtstart: {e}"))?;
        let zone = occurrence
            .time_zone()
            .and_then(|tz| tz.iana_name())
            .unwrap_or("UTC")
            .to_owned();
        let rule = rrule.map(parse_rule).transpose()?;
        Ok(Self {
            start,
            rule,
            zone,
            first: occurrence.key() * 1000,
        })
    }

    pub(super) fn first(&self, now: i64) -> Result<i64, String> {
        if self.first <= now {
            return Err("dtstart must be in the future.".into());
        }
        let key = self.first.div_euclid(1000);
        if let Some(rule) = &self.rule
            && self.in_range(rule, key, key + 1, 1)? != [self.first]
        {
            return Err("dtstart must match the first occurrence of rrule. Check the selected dates, weekdays, times and end condition.".into());
        }
        Ok(self.first)
    }

    pub(super) fn after(&self, now: i64) -> Result<Option<i64>, String> {
        match &self.rule {
            None => Ok(None),
            Some(rule) => Ok(self
                .in_range(rule, now.div_euclid(1000) + 1, max_instant() + 1, 1)?
                .pop()),
        }
    }

    /// Every occurrence later than `after` and before `to`.
    pub(super) fn between(&self, after: i64, to: i64) -> Result<Vec<i64>, String> {
        match &self.rule {
            None => Ok(Vec::new()),
            Some(rule) => self.in_range(
                rule,
                after.div_euclid(1000) + 1,
                (to - 1).div_euclid(1000) + 1,
                usize::MAX,
            ),
        }
    }

    pub(super) fn describe(&self) -> Value {
        let start = self.start.civil();
        let date = start.date();
        let local = format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}",
            date.year(),
            date.month(),
            date.day(),
            start.hour(),
            start.minute()
        );

        let recurrence = self.rule.as_ref().map(|rule| {
            let freq = rule.freq();
            let mut hours = rule.by_hour().to_vec();
            let mut minutes = rule.by_minute().to_vec();
            if freq > Freq::Hourly && hours.is_empty() {
                hours.push(start.hour());
            }
            if freq > Freq::Minutely && minutes.is_empty() {
                minutes.push(start.minute());
            }

            let mut weekdays = rule
                .by_day()
                .iter()
                .map(|d| json!({"day":d.weekday().code(),"ordinal":d.ordinal()}))
                .collect::<Vec<_>>();
            if freq == Freq::Weekly && weekdays.is_empty() {
                weekdays.push(json!({"day":date.weekday().code()}));
            }

            let mut month_days = rule.by_month_day().to_vec();
            let mut months = rule.by_month().iter().map(|m| m.num()).collect::<Vec<_>>();
            if freq >= Freq::Monthly
                && weekdays.is_empty()
                && month_days.is_empty()
                && rule.by_year_day().is_empty()
                && rule.by_week_no().is_empty()
            {
                month_days.push(i16::from(date.day()));
                if freq == Freq::Yearly && months.is_empty() {
                    months.push(date.month());
                }
            }

            let until = match rule.until() {
                Some(Until::Utc(t)) => Some(instant(t.civil_seconds() * 1000)),
                _ => None,
            };
            let mut result = json!({
                "frequency":freq.as_str().to_ascii_lowercase(),"interval":rule.interval(),
                "months":months,"monthDays":month_days,"weekdays":weekdays,
                "yearDays":rule.by_year_day(),"weekNumbers":rule.by_week_no(),
                "setPositions":rule.by_set_pos(),"count":rule.count(),"until":until
            });
            if freq == Freq::Weekly || !rule.by_week_no().is_empty() {
                result["weekStart"] = json!(rule.wkst().code());
            }
            if freq > Freq::Hourly {
                result["times"] = json!(
                    hours
                        .iter()
                        .flat_map(|h| minutes.iter().map(move |m| format!("{h:02}:{m:02}")))
                        .collect::<Vec<_>>()
                );
            } else {
                result["hours"] = json!(hours);
                result["minutes"] = json!(minutes);
            }
            result
                .as_object_mut()
                .unwrap()
                .retain(|_, v| !v.is_null() && !v.as_array().is_some_and(Vec::is_empty));
            result
        });

        json!({"startLocal":local,"timeZone":self.zone,"recurrence":recurrence})
    }

    fn in_range(&self, rule: &Rule, from: i64, to: i64, limit: usize) -> Result<Vec<i64>, String> {
        let options = Options::default()
            .with_compat(Compat::strict().with_dtstart(DtstartPolicy::OnlyIfMatching));
        RecurrenceSet::from_parts(
            self.start.clone(),
            vec![rule.clone()],
            vec![],
            vec![],
            vec![],
            options,
        )
        .and_then(|set| set.between_keys_limited(from, to, limit))
        .map(|items| items.iter().map(|item| item.key() * 1000).collect())
        .map_err(|e| format!("Cannot calculate rrule for dtstart: {e}"))
    }
}

fn parse_rule(raw: &str) -> Result<Rule, String> {
    if raw.contains(['\r', '\n', ':']) {
        return Err(
            "rrule must contain one FREQ rule without a prefix or additional dates.".into(),
        );
    }
    let rule = Rule::parse(raw).map_err(|e| format!("Invalid rrule: {e}"))?;
    if rule.freq() == Freq::Secondly || !rule.by_second().is_empty() {
        return Err("rrule requires minute precision. Omit SECONDLY and BYSECOND.".into());
    }
    if rule.rscale().is_some() || rule.skip().is_some() {
        return Err("rrule must use the Gregorian calendar without RSCALE or SKIP.".into());
    }
    if rule
        .until()
        .is_some_and(|end| !matches!(end, Until::Utc(_)))
    {
        return Err("Use a UTC date and time for rrule UNTIL, e.g. 20261231T235959Z.".into());
    }
    Ok(rule)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ms(s: &str) -> i64 {
        chrono::DateTime::parse_from_rfc3339(s)
            .unwrap()
            .timestamp_millis()
    }

    fn timing(start: &str, rule: &str) -> Timing {
        let t = Timing::parse(start, Some(rule)).unwrap();
        t.first(0).unwrap();
        t
    }

    #[test]
    fn future_and_matching_first_minute_required() {
        for (start, rule) in [
            ("20261215", None),
            ("20261215T090000", None),
            ("TZID=Missing/A:20261215T090000", None),
            ("20261215T090001Z", None),
            ("20261215T090000Z", Some("FREQ=SECONDLY")),
            (
                "20261215T090000Z",
                Some("FREQ=MONTHLY;RSCALE=GREGORIAN;SKIP=FORWARD"),
            ),
            ("20261215T090000Z", Some("FREQ=DAILY;UNTIL=20261216T090000")),
            (
                "20261215T090000Z",
                Some("FREQ=DAILY;UNTIL=20261214T090000Z"),
            ),
            ("20261215T090000Z", Some("FREQ=DAILY;BYSECOND=0,30")),
            ("20261215T090000Z", Some("FREQ=DAILY\nRRULE:FREQ=MONTHLY")),
            ("20261215T090000Z", Some("FREQ=DAILY;BYHOUR=10")),
            ("20261215T090000Z", Some("FREQ=WEEKLY;BYDAY=MO,WE;COUNT=3")),
            (
                "20261215T090000Z",
                Some("FREQ=DAILY;COUNT=2;UNTIL=20261221T090000Z"),
            ),
            ("20261215T090000Z", Some("FREQ=DAILY;UNTIL=20261216")),
        ] {
            assert!(
                Timing::parse(start, rule).and_then(|t| t.first(0)).is_err(),
                "{start} {rule:?}"
            );
        }

        let t = Timing::parse("20261215T090000Z", None).unwrap();
        assert!(t.first(t.first).is_err());
        assert!(t.first(t.first + 1).is_err());
        assert_eq!(
            t.describe(),
            json!({"startLocal":"2026-12-15T09:00","timeZone":"UTC","recurrence":null})
        );
        assert_eq!(t.after(t.first).unwrap(), None);
    }

    #[test]
    fn omitted_selectors_are_projected_from_the_original_local_date() {
        let describe =
            |rule| timing("TZID=Asia/Seoul:20260331T010500", rule).describe()["recurrence"].clone();

        assert_eq!(describe("FREQ=HOURLY")["minutes"], json!([5]));
        let weekly = describe("FREQ=WEEKLY");
        assert_eq!(weekly["weekdays"], json!([{"day":"TU"}]));
        assert_eq!(weekly["times"], json!(["01:05"]));
        let yearly = describe("FREQ=YEARLY");
        assert_eq!(yearly["months"], json!([3]));
        assert_eq!(yearly["monthDays"], json!([31]));
        assert_eq!(yearly["times"], json!(["01:05"]));
        assert!(yearly.get("weekdays").is_none());
    }

    #[test]
    fn local_clock_changes_follow_the_library_and_an_old_minutely_series_can_jump_ahead() {
        for (stamp, expected) in [
            (
                "TZID=America/New_York:20260308T023000",
                "2026-03-08T07:30:00Z",
            ),
            (
                "TZID=America/New_York:20261101T013000",
                "2026-11-01T05:30:00Z",
            ),
        ] {
            assert_eq!(
                Timing::parse(stamp, None).unwrap().first(0).unwrap(),
                ms(expected)
            );
        }

        let t = timing("TZID=Asia/Seoul:20100101T090000", "FREQ=MINUTELY");
        assert_eq!(
            t.after(ms("2026-12-15T23:59:59.999Z")).unwrap(),
            Some(ms("2026-12-16T00:00:00Z"))
        );
    }

    #[test]
    fn remaining_count_and_inclusive_end_keep_the_original_anchor() {
        for end in ["COUNT=3", "UNTIL=20261221T000000Z"] {
            let t = timing(
                "TZID=Asia/Seoul:20261215T090000",
                &format!("FREQ=DAILY;INTERVAL=3;{end}"),
            );
            let last = ms("2026-12-21T00:00:00Z");
            assert_eq!(t.first, ms("2026-12-15T00:00:00Z"));
            assert_eq!(t.describe()["timeZone"], "Asia/Seoul");
            assert_eq!(t.after(ms("2026-12-18T00:00:00Z")).unwrap(), Some(last));
            assert_eq!(t.after(last).unwrap(), None);
        }
    }

    #[test]
    fn overnight_filters_multiple_times_and_late_wakeup() {
        let t = timing("20261215T090000Z", "FREQ=MINUTELY;INTERVAL=20");
        assert_eq!(
            t.after(ms("2026-12-15T10:53:00Z")).unwrap(),
            Some(ms("2026-12-15T11:00:00Z"))
        );

        let t = timing(
            "20261215T090000Z",
            "FREQ=MINUTELY;INTERVAL=30;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9,10,11,12,13,14,15,16,17;UNTIL=20261231T173000Z",
        );
        assert_eq!(
            t.after(ms("2026-12-18T17:30:00Z")).unwrap(),
            Some(ms("2026-12-21T09:00:00Z"))
        );
        assert_eq!(t.describe()["recurrence"]["until"], "2026-12-31T17:30:00Z");

        let t = timing(
            "20261214T090000Z",
            "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;BYHOUR=9,17;BYMINUTE=0,30;WKST=SU",
        );
        assert_eq!(
            t.describe()["recurrence"]["times"],
            json!(["09:00", "09:30", "17:00", "17:30"])
        );
        assert_eq!(t.describe()["recurrence"]["weekStart"], "SU");
        assert_eq!(
            t.after(ms("2026-12-16T17:30:00Z")).unwrap(),
            Some(ms("2026-12-28T09:00:00Z"))
        );
    }

    #[test]
    fn a_span_lists_what_asking_for_the_next_one_repeatedly_would() {
        let (from, to) = (ms("2026-10-25T00:00:00Z"), ms("2026-12-06T00:00:00Z"));
        for (start, rule, expected) in [
            ("20260101T090000Z", "FREQ=DAILY", 42),
            ("20261101T090000Z", "FREQ=DAILY;COUNT=3", 3),
            ("20260101T090000Z", "FREQ=DAILY;COUNT=3", 0),
            ("20261020T090000Z", "FREQ=DAILY;UNTIL=20261030T090000Z", 6),
            ("20260131T090000Z", "FREQ=MONTHLY;BYMONTHDAY=31", 1),
            ("20260105T090000Z", "FREQ=WEEKLY;INTERVAL=2", 3),
            (
                "20260130T170000Z",
                "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
                2,
            ),
            ("TZID=America/New_York:20260301T013000", "FREQ=DAILY", 42),
            (
                "TZID=America/New_York:20260302T090000",
                "FREQ=MINUTELY;INTERVAL=30;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9,10,11,12,13,14,15,16",
                480,
            ),
        ] {
            let t = timing(start, rule);
            let mut one_by_one = Vec::new();
            let mut at = from - 1;
            while let Some(next) = t.after(at).unwrap().filter(|next| *next < to) {
                one_by_one.push(next);
                at = next;
            }

            assert_eq!(one_by_one.len(), expected, "{start} {rule}");
            assert_eq!(t.between(from - 1, to).unwrap(), one_by_one);
        }
    }

    #[test]
    fn a_span_leaves_out_both_of_its_ends() {
        let t = timing("20261215T090000Z", "FREQ=MINUTELY");
        let at = |minute: i64| t.first + minute * 60_000;

        assert_eq!(t.between(at(0), at(3)).unwrap(), [at(1), at(2)]);
        assert_eq!(t.between(at(0), at(3) + 1).unwrap(), [at(1), at(2), at(3)]);
        assert_eq!(t.between(at(0) - 1, at(1)).unwrap(), [at(0)]);
        assert!(t.between(at(3), at(1)).unwrap().is_empty());

        let once = Timing::parse("20261215T090000Z", None).unwrap();
        assert!(once.between(0, i64::MAX).unwrap().is_empty());
    }

    #[test]
    fn calendar_and_zone_are_not_fixed_durations() {
        for (start, rule, next) in [
            ("20260131T090000Z", "FREQ=MONTHLY", "2026-03-31T09:00:00Z"),
            ("20240229T000000Z", "FREQ=YEARLY", "2028-02-29T00:00:00Z"),
            (
                "20260331T170000Z",
                "FREQ=MONTHLY;BYMONTH=3,6,9,12;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
                "2026-06-30T17:00:00Z",
            ),
            (
                "20260327T090000Z",
                "FREQ=MONTHLY;BYDAY=-1FR",
                "2026-04-24T09:00:00Z",
            ),
            (
                "20260327T090000Z",
                "FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1",
                "2026-04-24T09:00:00Z",
            ),
            (
                "TZID=America/New_York:20260306T090000",
                "FREQ=DAILY;INTERVAL=3",
                "2026-03-09T13:00:00Z",
            ),
        ] {
            let t = timing(start, rule);
            assert_eq!(t.after(t.first).unwrap(), Some(ms(next)));
            assert!(!t.describe()["recurrence"].is_null());
        }
    }
}
