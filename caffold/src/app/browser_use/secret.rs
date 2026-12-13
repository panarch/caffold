//! A request owns the original tab and document until the person submits or it expires.

mod binding;

use super::{ApiError, bad, busy, cdp::Document, cli::Target};
use crate::agent::browser_tools::{SecretInput, SecretTarget};
use binding::Binding;
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::watch,
    time::{Instant, sleep_until},
};
use uuid::Uuid;

const LIFETIME: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Default)]
pub(super) struct Requests(Arc<Mutex<HashMap<Uuid, Arc<Request>>>>);

pub(in crate::app) struct Request {
    pub id: Uuid,
    pub task: String,
    target: Target,
    document: Document,
    spec: SecretInput,
    delivery: Mutex<Delivery>,
    expires: Instant,
    phase: Mutex<Phase>,
    finished: watch::Sender<Option<Outcome>>,
}

#[derive(Clone, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(in crate::app) enum Delivery {
    Pending,
    Accepted { turn_id: String, message_id: String },
    Unconfirmed,
    Rejected,
}

enum Phase {
    Pending(Box<Binding>),
    Applying,
    Finished(Outcome),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::app) enum Outcome {
    Applied,
    Failed,
    Expired,
    Incomplete,
}

impl Outcome {
    pub fn code(self) -> &'static str {
        match self {
            Self::Applied => "applied",
            Self::Failed => "failed",
            Self::Expired => "expired",
            Self::Incomplete => "incomplete",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::Applied => {
                "Caffold applied the requested input. Check the original tab and continue."
            }
            Self::Failed => {
                "Caffold could not apply the requested input. Check the original tab before requesting it again."
            }
            Self::Expired => {
                "The browser input request expired. Check the original tab before requesting input again."
            }
            Self::Incomplete => {
                "The browser input may have been partially applied. Inspect the original tab before continuing."
            }
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "applied" => Some(Self::Applied),
            "failed" => Some(Self::Failed),
            "expired" => Some(Self::Expired),
            "incomplete" => Some(Self::Incomplete),
            _ => None,
        }
    }
}

#[derive(Serialize)]
pub(in crate::app) struct RequestInfo {
    pub id: Uuid,
    pub origin: String,
    pub status: &'static str,
    pub keypad: bool,
    pub delivery: Delivery,
}

impl Requests {
    pub async fn register(
        &self,
        task: &str,
        target: Target,
        spec: SecretInput,
    ) -> Result<(Arc<Request>, bool), ApiError> {
        let (document, binding) = Binding::prepare(&target, &spec)
            .await
            .map_err(|_| bad("The requested document or input target could not be verified."))?;

        let mut all = self.0.lock().unwrap();
        let now = Instant::now();
        all.retain(|_, r| r.expires + LIFETIME > now || r.active());
        if let Some(r) = all.values().find(|r| r.target == target && r.active()) {
            if r.task == task && r.spec == spec && r.document == document {
                return Ok((r.clone(), false));
            }
            return Err(busy("An input request already owns this tab."));
        }

        let request = Arc::new(Request {
            id: Uuid::new_v4(),
            task: task.to_owned(),
            target,
            document,
            spec,
            delivery: Mutex::new(Delivery::Pending),
            expires: now + LIFETIME,
            phase: Mutex::new(Phase::Pending(Box::new(binding))),
            finished: watch::channel(None).0,
        });
        all.insert(request.id, request.clone());
        Ok((request, true))
    }

    pub fn get(&self, task: &str, id: Uuid) -> Option<Arc<Request>> {
        self.0
            .lock()
            .unwrap()
            .get(&id)
            .filter(|r| r.task == task && Instant::now() < r.expires + LIFETIME)
            .cloned()
    }

    pub fn pending(&self, task: &str, target: &Target) -> Option<Arc<Request>> {
        self.0
            .lock()
            .unwrap()
            .values()
            .find(|r| r.task == task && &r.target == target && r.active())
            .cloned()
    }

    pub fn retire(&self, task: &str) {
        self.0.lock().unwrap().retain(|_, r| {
            if r.task != task {
                return true;
            }
            r.invalidate();
            false
        });
    }
}

impl Request {
    pub fn delivered(&self, delivery: Delivery) {
        *self.delivery.lock().unwrap() = delivery;
    }

    pub(super) fn target(&self) -> &Target {
        &self.target
    }

    pub(super) fn matches_document(&self, document: &Document) -> bool {
        self.document == *document
    }

    pub(super) fn observe(&self, document: &Document) {
        if &self.document != document {
            self.invalidate();
        }
    }

    pub(super) fn invalidate(&self) {
        let mut phase = self.phase.lock().unwrap();
        let outcome = match &*phase {
            Phase::Pending(_) => Outcome::Expired,
            Phase::Applying => Outcome::Incomplete,
            Phase::Finished(_) => return,
        };
        *phase = Phase::Finished(outcome);
        self.finished.send_replace(Some(outcome));
    }

    fn active(&self) -> bool {
        !matches!(*self.phase.lock().unwrap(), Phase::Finished(_))
    }

    pub fn info(&self) -> RequestInfo {
        let phase = self.phase.lock().unwrap();
        let status = match &*phase {
            Phase::Pending(_) => "pending",
            Phase::Applying => "applying",
            Phase::Finished(s) => s.code(),
        };

        RequestInfo {
            delivery: self.delivery.lock().unwrap().clone(),
            id: self.id,
            origin: self.document.origin.clone(),
            status,
            keypad: matches!(self.spec.target, SecretTarget::Keypad { .. }),
        }
    }

    pub async fn result(&self) -> Outcome {
        let mut updates = self.finished.subscribe();
        tokio::select! {
            _ = updates.wait_for(Option::is_some) => {}
            _ = sleep_until(self.expires) => self.invalidate(),
        }
        self.finished.borrow().unwrap_or(Outcome::Expired)
    }

    pub async fn submit(&self, value: String) -> Result<RequestInfo, ApiError> {
        if Instant::now() >= self.expires {
            self.invalidate();
        }

        let binding = {
            let mut phase = self.phase.lock().unwrap();
            match &*phase {
                Phase::Pending(_) => {}
                Phase::Applying | Phase::Finished(_) => {
                    drop(phase);
                    return Ok(self.info());
                }
            }

            if value.is_empty()
                || value.len() > 4096
                || matches!(self.spec.target, SecretTarget::Keypad { .. })
                    && (value.len() > 32 || !value.bytes().all(|c| c.is_ascii_digit()))
            {
                return Err(bad("Invalid input for this request."));
            }

            let Phase::Pending(binding) = std::mem::replace(&mut *phase, Phase::Applying) else {
                unreachable!()
            };
            binding
        };

        let outcome = binding
            .apply(&self.spec, &self.document, &value, || {
                Instant::now() < self.expires
                    && matches!(*self.phase.lock().unwrap(), Phase::Applying)
            })
            .await;
        drop(value);

        let mut phase = self.phase.lock().unwrap();
        if matches!(*phase, Phase::Applying) {
            *phase = Phase::Finished(outcome);
            self.finished.send_replace(Some(outcome));
        }
        drop(phase);
        Ok(self.info())
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{evaluate, next_frame, with_portal};
    use super::*;
    use crate::agent::browser_tools::{BrowserCall, Point};
    use anyhow::Result;
    use serde_json::json;

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_duplicate_submissions_fill_only_the_original_fields_once() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "?confirm").await?;
            site.open(&site.peer, "?confirm").await?;

            let spec = site.passwords();
            let request = site.request(spec.clone()).await?;
            let (duplicate, notice) = site
                .host
                .execute(&site.task.id, None, BrowserCall::Request(spec))
                .await?;
            let duplicate: serde_json::Value = serde_json::from_str(&duplicate)?;
            assert!(notice.is_none());
            assert_eq!(duplicate["requestId"], request.id.to_string());
            assert!(site.host.request(&site.peer.id, request.id).is_err());

            assert!(request.submit(String::new()).await.is_err());
            assert_eq!(request.info().status, "pending");

            let (first, second) = tokio::join!(
                request.submit("test-only".into()),
                request.submit("test-only".into())
            );
            first?;
            second?;
            assert_eq!(request.result().await, Outcome::Applied);

            let fields = r#"() => ({
                entries,
                password: document.querySelector('#pin').value,
                confirmation: document.querySelector('#confirm').value,
                focus: document.activeElement.id,
            })"#;
            assert_eq!(
                evaluate(&site.task.session, fields).await?,
                json!({
                    "entries": 1,
                    "password": "test-only",
                    "confirmation": "test-only",
                    "focus": "other"
                })
            );

            assert_eq!(
                evaluate(&site.peer.session, fields).await?,
                json!({
                    "entries": 0,
                    "password": "",
                    "confirmation": "",
                    "focus": "other"
                })
            );
            Ok(())
        })
        .await
    }

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_revalidates_the_field_and_document_before_submission() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "?confirm").await?;
            let session = &site.task.session;

            let replaced = site.request(site.passwords()).await?;
            evaluate(session, "() => { pin.replaceWith(pin.cloneNode()) }").await?;
            assert_eq!(replaced.submit("unused".into()).await?.status, "expired");

            let read_only = site.request(site.passwords()).await?;
            evaluate(session, "() => { pin.readOnly = true }").await?;
            assert_eq!(read_only.submit("unused".into()).await?.status, "failed");
            evaluate(session, "() => { pin.readOnly = false }").await?;

            let navigated = site.request(site.passwords()).await?;
            session.run(&["reload"]).await?;
            assert_eq!(navigated.submit("unused".into()).await?.status, "expired");
            assert_eq!(evaluate(session, "() => pin.value").await?, "");

            let unanswered = site.request(site.passwords()).await?;
            session.run(&["reload"]).await?;
            tokio::time::pause();
            assert_eq!(unanswered.result().await, Outcome::Expired);
            assert!(Instant::now() >= unanswered.expires);
            tokio::time::resume();
            assert_eq!(unanswered.submit("unused".into()).await?.status, "expired");
            assert_eq!(evaluate(session, "() => pin.value").await?, "");
            Ok(())
        })
        .await
    }

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_keypad_accepts_button_highlights_and_keeps_streaming() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "?keypad&layout=6395402178").await?;
            let session = &site.task.session;

            let bounds = evaluate(
                session,
                r#"() => {
                const rect = document.querySelector('#keys').getBoundingClientRect();
                return { x: Math.ceil(rect.x), y: Math.ceil(rect.y) };
            }"#,
            )
            .await?;
            let x = bounds["x"].as_u64().unwrap() as u32;
            let y = bounds["y"].as_u64().unwrap() as u32;

            // Centers of digits 0 through 9 in the fixture's shuffled layout.
            let keys = [
                (25, 75),
                (125, 75),
                (75, 75),
                (75, 25),
                (225, 25),
                (175, 25),
                (25, 25),
                (175, 75),
                (225, 75),
                (125, 25),
            ]
            .map(|(dx, dy)| Point {
                x: x + dx,
                y: y + dy,
            });

            let request = site
                .request(SecretInput {
                    origin: site.origin.clone(),
                    target: SecretTarget::Keypad { keys },
                })
                .await?;
            assert!(request.submit("12x".into()).await.is_err());
            assert_eq!(evaluate(session, "() => typed.length").await?, 0);

            let mut observer = site.watch(Some(request.id)).await?;
            let original = next_frame(&mut observer).await?;
            assert_eq!(original["request"]["status"], "pending");

            assert_eq!(request.submit("022910".into()).await?.status, "applied");
            assert_eq!(evaluate(session, "() => typed === '022910'").await?, true);

            tokio::time::timeout(Duration::from_secs(12), async {
                loop {
                    let frame = next_frame(&mut observer).await?;
                    assert_eq!(frame["kind"], "frame");
                    assert!(frame["data"].is_string());
                    if frame["request"]["status"] == "applied" && frame["data"] != original["data"]
                    {
                        break;
                    }
                }
                anyhow::Ok(())
            })
            .await??;
            Ok(())
        })
        .await
    }

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_keypad_checks_the_original_buttons_and_their_digits() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "?keypad&layout=0123456789").await?;
            let session = &site.task.session;

            let centers = evaluate(
                session,
                r#"() => Array.from(document.querySelectorAll('#keys button'), button => {
                    const { x, y, width, height } = button.getBoundingClientRect();
                    return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
                })"#,
            )
            .await?;
            let keys: [Point; 10] = serde_json::from_value(centers)?;

            let mut swapped = keys.clone();
            swapped.swap(0, 1);
            let wrong = SecretInput {
                origin: site.origin.clone(),
                target: SecretTarget::Keypad { keys: swapped },
            };
            assert!(site.request(wrong).await.is_err());

            let input = SecretInput {
                origin: site.origin.clone(),
                target: SecretTarget::Keypad { keys },
            };
            let disabled = site.request(input.clone()).await?;
            evaluate(
                session,
                "() => { document.querySelector('#keys button').disabled = true; }",
            )
            .await?;
            assert_eq!(disabled.submit("012".into()).await?.status, "expired");
            assert_eq!(evaluate(session, "() => typed.length").await?, 0);
            evaluate(
                session,
                "() => { document.querySelector('#keys button').disabled = false; }",
            )
            .await?;

            let replaced = site.request(input.clone()).await?;
            evaluate(
                session,
                r#"() => {
                    const key = document.querySelector('#keys button:last-child');
                    key.replaceWith(key.cloneNode(true));
                }"#,
            )
            .await?;
            assert_eq!(replaced.submit("012".into()).await?.status, "expired");
            assert_eq!(evaluate(session, "() => typed.length").await?, 0);

            let changed = site.request(input).await?;
            evaluate(
                session,
                r#"() => {
                    const keys = document.querySelectorAll('#keys button');
                    keys[0].addEventListener('click', () => {
                        keys[1].textContent = '2';
                        keys[2].textContent = '1';
                    });
                }"#,
            )
            .await?;
            assert_eq!(changed.submit("012".into()).await?.status, "incomplete");
            assert_eq!(evaluate(session, "() => typed.length").await?, 1);
            Ok(())
        })
        .await
    }
}
