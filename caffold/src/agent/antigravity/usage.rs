//! Model-free quota query through the CLI's usage command.
use super::AntigravityError;
use chrono::DateTime;
use serde::{Deserialize, Deserializer, Serialize};
use std::{path::Path, process::Stdio, time::Duration};

#[derive(Debug, Clone, Default, Serialize)]
pub(super) struct UsageStatus {
    windows: Vec<UsageWindow>,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UsageWindow {
    group: String,
    period: Period,
    percent: f64,
    resets_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Period {
    FiveHours,
    Weekly,
}

#[derive(Deserialize)]
struct Report {
    status: String,
    num_turns: u64,
    command: NativeCommand,
}

#[derive(Deserialize)]
struct NativeCommand {
    name: String,
    data: Quota,
}

#[derive(Deserialize)]
struct Quota {
    groups: Vec<Group>,
}

#[derive(Deserialize)]
struct Group {
    name: String,
    buckets: Vec<Bucket>,
}

#[derive(Deserialize)]
struct Bucket {
    window: String,
    #[serde(default, deserialize_with = "present_fraction")]
    remaining_fraction: Option<f64>,
    reset_time: Option<String>,
}

impl UsageStatus {
    pub(super) fn from_result(result: Result<Self, AntigravityError>) -> Self {
        result.unwrap_or_else(|error| Self {
            windows: vec![],
            error: Some(error.to_string()),
        })
    }

    pub(super) async fn read(executable: &Path, cwd: &str) -> Result<Self, AntigravityError> {
        let output = tokio::time::timeout(
            Duration::from_secs(30),
            tokio::process::Command::new(executable)
                .args(["usage", "--json"])
                .current_dir(cwd)
                .stdin(Stdio::null())
                .kill_on_drop(true)
                .output(),
        )
        .await
        .map_err(|_| invalid("native usage read timed out"))?
        .map_err(|error| AntigravityError::Unreachable(error.to_string()))?;
        if !output.status.success() {
            return Err(invalid(
                "agy usage failed; check CLI authentication and retry",
            ));
        }
        Self::from_report(&output.stdout)
    }

    fn from_report(bytes: &[u8]) -> Result<Self, AntigravityError> {
        let report: Report = serde_json::from_slice(bytes)
            .map_err(|error| invalid(&format!("invalid native usage report: {error}")))?;
        if report.status != "SUCCESS" || report.num_turns != 0 || report.command.name != "usage" {
            return Err(invalid(
                "native usage was not a successful model-free command",
            ));
        }

        let mut windows = Vec::new();
        for group in report.command.data.groups {
            if group.name.is_empty() {
                return Err(invalid("native quota group is empty"));
            }
            for bucket in group.buckets {
                let period = match bucket.window.as_str() {
                    "5h" => Period::FiveHours,
                    "weekly" => Period::Weekly,
                    _ => continue,
                };
                let Some(remaining_fraction) = bucket.remaining_fraction else {
                    continue;
                };
                if !(0.0..=1.0).contains(&remaining_fraction) {
                    return Err(invalid("native quota remaining fraction is invalid"));
                }

                let resets_at = match bucket.reset_time {
                    Some(time) => Some(
                        DateTime::parse_from_rfc3339(&time)
                            .map_err(|_| invalid("native quota reset time is invalid"))?
                            .to_rfc3339(),
                    ),
                    None => None,
                };
                windows.push(UsageWindow {
                    group: match group.name.as_str() {
                        "Gemini Models" => "Gemini",
                        "Claude and GPT models" => "Claude / GPT",
                        other => other,
                    }
                    .into(),
                    period,
                    percent: (1.0 - remaining_fraction) * 100.0,
                    resets_at,
                });
            }
        }

        if windows.is_empty() {
            return Err(invalid("Antigravity did not report quota windows"));
        }
        Ok(Self {
            windows,
            error: None,
        })
    }
}

fn present_fraction<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<f64>, D::Error> {
    f64::deserialize(deserializer).map(Some)
}

fn invalid(message: &str) -> AntigravityError {
    AntigravityError::Protocol(message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    // The shape `agy` 1.5.27 prints: a window with nothing used has no `reset_time`.
    fn report() -> Value {
        json!({"conversation_id":"","status":"SUCCESS",
            "response":"Gemini Models\tWeekly Limit Remaining\t75%\t2026-11-07T08:50:32Z\nGemini Models\tFive Hour Limit Remaining\t100%\t2026-11-06T09:33:37Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t\n",
            "duration_seconds":0,"num_turns":0,
            "usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0},
            "command":{"name":"usage","data":{"description":"Within each group, models share a weekly limit and a 5-hour limit.","groups":[
            {"name":"Gemini Models","description":"Models within this group: Gemini 4 Neon","buckets":[
                {"id":"gemini-weekly","name":"Weekly Limit Remaining","description":"You have used some of your weekly limit.","window":"weekly","remaining_fraction":0.75,"reset_time":"2026-11-07T08:50:32Z"},
                {"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":1.0,"reset_time":"2026-11-06T09:33:37Z"}
            ]},
            {"name":"Claude and GPT models","description":"Models within this group: Claude Opus 5.5","buckets":[
                {"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":1},
                {"id":"3p-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":1}
            ]}
        ]}}})
    }

    #[test]
    fn native_structured_quota_is_used_without_parsing_display_text() {
        let usage = UsageStatus::from_report(&serde_json::to_vec(&report()).unwrap()).unwrap();
        assert_eq!(usage.windows.len(), 4);
        assert_eq!(usage.windows[0].group, "Gemini");
        assert_eq!(usage.windows[0].period, Period::Weekly);
        assert_eq!(usage.windows[0].percent, 25.0);
        assert_eq!(
            usage.windows[0].resets_at.as_deref(),
            Some("2026-11-07T08:50:32+00:00")
        );
        assert_eq!(usage.windows[1].period, Period::FiveHours);
        assert_eq!(usage.windows[1].percent, 0.0);
        assert_eq!(
            usage.windows[1].resets_at.as_deref(),
            Some("2026-11-06T09:33:37+00:00")
        );
    }

    #[test]
    fn a_window_without_a_reset_time_keeps_its_usage_and_leaves_the_reset_unknown() {
        let usage = UsageStatus::from_report(&serde_json::to_vec(&report()).unwrap()).unwrap();
        assert_eq!(usage.windows.len(), 4);
        for window in &usage.windows[2..] {
            assert_eq!(window.group, "Claude / GPT");
            assert_eq!(window.percent, 0.0);
            assert_eq!(window.resets_at, None);
        }
        let status = serde_json::to_value(&usage).unwrap();
        assert_eq!(status["windows"][2]["resetsAt"], Value::Null);
        assert_eq!(status["error"], Value::Null);
    }

    #[test]
    fn rejects_a_remaining_fraction_of_the_wrong_type() {
        let mut report = report();
        report["command"]["data"]["groups"][0]["buckets"][0]["remaining_fraction"] = json!("0.75");

        let error = UsageStatus::from_report(&serde_json::to_vec(&report).unwrap()).unwrap_err();

        assert!(matches!(error, AntigravityError::Protocol(message)
            if message.starts_with("invalid native usage report:") && message.contains("invalid type")));
    }

    #[test]
    fn rejects_an_explicit_null_remaining_fraction() {
        let mut report = report();
        report["command"]["data"]["groups"][0]["buckets"][0]["remaining_fraction"] = Value::Null;

        let error = UsageStatus::from_report(&serde_json::to_vec(&report).unwrap()).unwrap_err();

        assert!(matches!(error, AntigravityError::Protocol(message)
            if message.starts_with("invalid native usage report:") && message.contains("invalid type")));
    }

    #[test]
    fn skips_a_bucket_without_remaining_quota_and_keeps_the_reported_windows() {
        let report = br#"{
            "status": "SUCCESS",
            "num_turns": 0,
            "command": {"name": "usage", "data": {"groups": [
                {"name": "Gemini Models", "buckets": [
                    {"window": "weekly", "remaining_fraction": 0.75, "reset_time": "2026-12-13T14:29:01Z"},
                    {"window": "5h"}
                ]},
                {"name": "Claude and GPT models", "buckets": [
                    {"window": "weekly", "remaining_amount": 0, "remaining_fraction": 0}
                ]}
            ]}}
        }"#;

        let usage = UsageStatus::from_report(report).unwrap();

        assert_eq!(
            serde_json::to_value(usage).unwrap(),
            json!({"windows": [
                {"group": "Gemini", "period": "weekly", "percent": 25.0, "resetsAt": "2026-12-13T14:29:01+00:00"},
                {"group": "Claude / GPT", "period": "weekly", "percent": 100.0, "resetsAt": null}
            ], "error": null})
        );
    }

    #[test]
    fn rejects_a_remaining_fraction_above_one() {
        let mut report = report();
        report["command"]["data"]["groups"][0]["buckets"][0]["remaining_fraction"] = json!(1.1);

        let error = UsageStatus::from_report(&serde_json::to_vec(&report).unwrap()).unwrap_err();

        assert!(matches!(error, AntigravityError::Protocol(message)
            if message == "native quota remaining fraction is invalid"));
    }

    #[test]
    fn rejects_a_remaining_fraction_below_zero() {
        let mut report = report();
        report["command"]["data"]["groups"][0]["buckets"][0]["remaining_fraction"] = json!(-0.1);

        let error = UsageStatus::from_report(&serde_json::to_vec(&report).unwrap()).unwrap_err();

        assert!(matches!(error, AntigravityError::Protocol(message)
            if message == "native quota remaining fraction is invalid"));
    }

    #[test]
    fn reports_no_quota_windows_when_all_buckets_omit_remaining_quota() {
        let report = br#"{
            "status": "SUCCESS",
            "num_turns": 0,
            "command": {"name": "usage", "data": {"groups": [
                {"name": "Gemini Models", "buckets": [{"window": "weekly"}, {"window": "5h"}]},
                {"name": "Claude and GPT models", "buckets": [{"window": "weekly"}]}
            ]}}
        }"#;

        let status = UsageStatus::from_result(UsageStatus::from_report(report));

        assert_eq!(
            serde_json::to_value(status).unwrap(),
            json!({
                "windows": [],
                "error": "Antigravity protocol error: Antigravity did not report quota windows"
            })
        );
    }

    #[test]
    fn model_answers_missing_quota_and_invalid_native_values_are_unavailable() {
        for (pointer, value) in [
            ("/num_turns", json!(1)),
            ("/status", json!("ERROR")),
            ("/command/name", json!("prompt")),
            ("/command/data/groups", json!([])),
            (
                "/command/data/groups/0/buckets/0/reset_time",
                json!("unknown"),
            ),
        ] {
            let mut report = report();
            *report.pointer_mut(pointer).unwrap() = value;
            let status = UsageStatus::from_result(UsageStatus::from_report(
                &serde_json::to_vec(&report).unwrap(),
            ));
            assert!(status.windows.is_empty(), "{pointer}");
            assert!(status.error.is_some(), "{pointer}");
        }
        assert!(matches!(
            UsageStatus::from_report(b"model response"),
            Err(AntigravityError::Protocol(_))
        ));
    }
}
