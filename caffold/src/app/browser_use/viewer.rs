//! The browser and its tab selection belong to Playwright. Observers own only
//! their CDP connection, which is dropped when their socket disconnects.

use super::{
    BrowserUse, Request,
    cdp::{Document, Page},
    cli::{Session, Target},
};
use anyhow::{Result, ensure};
use axum::extract::ws::{Message, WebSocket};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::time::{Instant, MissedTickBehavior};
use uuid::Uuid;

/// What an observer keeps between looks at the browser.
struct Watch<'a> {
    task: &'a str,
    session: Session,
    /// A password link stays with its request's tab and document.
    pinned: Option<&'a Arc<Request>>,
    selection_at: Instant,
    target: Option<Target>,
    page: Option<Page>,
    last_request: Option<Arc<Request>>,
}

impl BrowserUse {
    pub(in crate::app) async fn watch(
        &self,
        task: String,
        id: Option<Uuid>,
        mut socket: WebSocket,
    ) {
        let pinned = id.and_then(|id| self.requests.get(&task, id));
        if (id.is_none() || pinned.is_some())
            && let Err(error) = self.stream(&task, pinned.as_ref(), &mut socket).await
        {
            tracing::info!(task_id = task, %error, "browser view ended");
        }

        let end = json!({ "kind": "ended", "request": pinned.map(|r| r.info()) });
        let _ = socket.send(Message::Text(end.to_string().into())).await;
        let _ = socket.send(Message::Close(None)).await;
    }

    /// Follows the Task's selected tab until the person leaves. Only a pinned
    /// view ends with its browser, tab or document.
    async fn stream(
        &self,
        task: &str,
        pinned: Option<&Arc<Request>>,
        socket: &mut WebSocket,
    ) -> Result<()> {
        let mut watch = Watch {
            task,
            session: self.session(task),
            pinned,
            selection_at: Instant::now(),
            target: None,
            page: None,
            last_request: None,
        };
        let mut tick = tokio::time::interval(Duration::from_millis(350));
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);

        loop {
            tokio::select! {
                message = socket.recv() => match message {
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => return Ok(()),
                },
                _ = tick.tick() => {}
            }

            let message = match self.look(&mut watch).await {
                Ok(Some(message)) => message,
                Err(error) if pinned.is_some() => return Err(error),
                // The person keeps the last view until a later look succeeds.
                Ok(None) | Err(_) => continue,
            };
            if socket
                .send(Message::Text(message.to_string().into()))
                .await
                .is_err()
            {
                return Ok(());
            }
        }
    }

    /// What to show now, or nothing when the browser gives no settled answer.
    async fn look(&self, watch: &mut Watch<'_>) -> Result<Option<Value>> {
        let empty = json!({ "kind": "empty", "request": null });

        if Instant::now() >= watch.selection_at {
            watch.selection_at = Instant::now() + Duration::from_secs(1);
            let selected = selection(&watch.session, watch.pinned).await?;
            if selected != watch.target {
                watch.target = selected;
                watch.page = None;
            }
            if watch.target.is_none() {
                return Ok(Some(empty));
            }
        }

        let Some(target) = &watch.target else {
            return Ok(None);
        };
        let page = match &mut watch.page {
            Some(page) => page,
            None => watch.page.insert(Page::watch(target).await?),
        };

        let captured = capture(page).await;
        if let Some(dialog) = page.dialog() {
            return Ok(Some(
                json!({ "kind": "waiting", "dialog": dialog, "request": null }),
            ));
        }
        if captured.is_err() {
            watch.page = None;
        }
        let Some((doc, image)) = captured? else {
            return Ok(None);
        };

        let request = watch
            .pinned
            .cloned()
            .or_else(|| self.requests.pending(watch.task, target))
            .or_else(|| {
                watch
                    .last_request
                    .take()
                    .filter(|r| r.target() == target && r.matches_document(&doc))
            });
        if let Some(r) = &request {
            r.observe(&doc);
            ensure!(
                watch.pinned.is_none() || r.matches_document(&doc),
                "Document changed"
            );
        }
        watch.last_request = request.clone();

        if doc.blank {
            return Ok(Some(empty));
        }
        Ok(Some(json!({
            "kind": "frame",
            "origin": doc.origin,
            "data": image,
            "request": request.map(|r| r.info())
        })))
    }
}

async fn selection(session: &Session, pinned: Option<&Arc<Request>>) -> Result<Option<Target>> {
    let browser = session.live().await?;
    if let Some(request) = pinned {
        let target = request.target();
        ensure!(browser.as_ref() == Some(&target.browser), "Browser ended");
        return Ok(Some(target.clone()));
    }

    match browser {
        Some(browser) => Ok(session.current(&browser).await?),
        None => Ok(None),
    }
}

/// The image is only current if the page kept its document while it was taken.
async fn capture(page: &mut Page) -> Result<Option<(Document, String)>> {
    let doc = page.document().await?;
    let image = page.screenshot().await?;
    Ok((page.document().await? == doc).then_some((doc, image)))
}

#[cfg(test)]
mod tests {
    use super::super::tests::{Watcher, evaluate, next_frame, with_portal};
    use super::*;
    use futures_util::SinkExt;
    use tokio_tungstenite::tungstenite::Message as ClientMessage;

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_watchers_follow_the_task_tab_and_cannot_type_into_it() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "?confirm").await?;
            site.open(&site.peer, "?confirm").await?;
            let session = &site.task.session;

            evaluate(
                session,
                r#"() => {
                document.body.style.background = '#fff5dd';
                other.style.caretColor = 'transparent';
            }"#,
            )
            .await?;

            evaluate(
                &site.peer.session,
                r#"() => {
                document.body.style.background = '#d1dfff';
                other.style.caretColor = 'transparent';
            }"#,
            )
            .await?;

            let browser = session.live().await?.unwrap();
            let selected = session.current(&browser).await?.unwrap();
            let expected = Page::connect(&selected).await?.screenshot().await?;

            let mut watcher = site.watch(None).await?;
            let frame = next_frame(&mut watcher).await?;
            assert_eq!(frame["origin"], site.origin);
            assert_eq!(frame["data"], expected);

            let mut second = site.watch(None).await?;
            assert_eq!(next_frame(&mut second).await?["kind"], "frame");

            let initial_email = evaluate(session, "() => other.value").await?;
            assert_eq!(initial_email, "demo@example.test");

            second
                .send(ClientMessage::Text(
                    r#"{"kind":"text","text":"stale-client"}"#.into(),
                ))
                .await?;

            // Wait for the host to process the message before inspecting the site.
            while next_frame(&mut second).await?["kind"] != "ended" {}
            assert_eq!(evaluate(session, "() => other.value").await?, initial_email);

            // The Task's own tab closes and its selection lands on the peer's.
            let peer = site.peer.session.current(&browser).await?.unwrap();
            let expected = Page::connect(&peer).await?.screenshot().await?;
            session.run(&["tab-close"]).await?;
            assert!(session.current(&browser).await? == Some(peer));
            until(&mut watcher, |frame| frame["data"] == expected).await?;

            // Only the profile's first, blank tab remains.
            session.run(&["tab-close"]).await?;
            until(&mut watcher, |message| message["kind"] == "empty").await?;

            let url = format!("{}/site", site.origin);
            session.run(&["goto", &url]).await?;
            until(&mut watcher, |frame| frame["origin"] == site.origin).await?;
            Ok(())
        })
        .await
    }

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_detaching_empties_the_view_until_the_task_returns() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "").await?;
            site.open(&site.peer, "").await?;
            let mut watcher = site.watch(None).await?;
            until(&mut watcher, |message| message["kind"] == "frame").await?;

            site.task.session.run(&["detach"]).await?;
            until(&mut watcher, |message| message["kind"] == "empty").await?;
            assert!(site.peer.session.live().await?.is_some());

            site.open(&site.task, "").await?;
            until(&mut watcher, |frame| frame["origin"] == site.origin).await?;
            Ok(())
        })
        .await
    }

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_watchers_wait_for_dialogs_and_resume() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "?confirm").await?;
            let session = &site.task.session;
            let mut watcher = site.watch(None).await?;
            until(&mut watcher, |message| message["kind"] == "frame").await?;

            ask(session).await;
            let dialog = until(&mut watcher, |message| message["kind"] == "waiting").await?;
            assert_eq!(dialog["dialog"], "Continue?");
            assert!(selection(session, None).await.is_err());

            // Five looks span a selection check, which the CLI refuses.
            for _ in 0..5 {
                assert_eq!(next_frame(&mut watcher).await?["kind"], "waiting");
            }
            let mut late = site.watch(None).await?;
            session.run(&["dialog-dismiss"]).await?;
            until(&mut watcher, |message| message["kind"] == "frame").await?;
            assert_eq!(next_frame(&mut late).await?["kind"], "frame");

            ask(session).await;
            until(&mut watcher, |message| message["dialog"] == "Continue?").await?;
            session.run(&["dialog-accept"]).await?;
            until(&mut watcher, |message| message["dialog"] == "Done").await?;
            session.run(&["dialog-accept"]).await?;
            until(&mut watcher, |message| message["kind"] == "frame").await?;
            Ok(())
        })
        .await
    }

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_request_link_waits_for_a_dialog_and_ends_with_its_tab() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "?confirm").await?;
            let session = &site.task.session;
            let request = site.request(site.passwords()).await?;
            let mut watcher = site.watch(Some(request.id)).await?;
            until(&mut watcher, |message| message["kind"] == "frame").await?;

            ask(session).await;
            until(&mut watcher, |message| message["kind"] == "waiting").await?;
            session.run(&["dialog-dismiss"]).await?;
            let frame = until(&mut watcher, |message| message["kind"] == "frame").await?;
            assert_eq!(frame["request"]["status"], "pending");

            session.run(&["tab-close"]).await?;
            while next_frame(&mut watcher).await?["kind"] != "ended" {}
            Ok(())
        })
        .await
    }

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_request_link_ends_after_a_same_origin_reload() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "?confirm").await?;
            let request = site.request(site.passwords()).await?;
            site.task.session.run(&["reload"]).await?;

            let mut watcher = site.watch(Some(request.id)).await?;
            let message = next_frame(&mut watcher).await?;
            assert_eq!(message["kind"], "ended");
            assert_eq!(message["request"]["status"], "expired");
            assert!(message.get("data").is_none());
            Ok(())
        })
        .await
    }

    #[tokio::test]
    #[ignore = "requires playwright-cli, Chrome or Chromium, and loopback sockets"]
    async fn public_cli_request_link_keeps_the_original_tab_and_reports_its_result() -> Result<()> {
        with_portal(async |site| {
            site.open(&site.task, "?confirm").await?;
            let session = &site.task.session;
            evaluate(session, "() => { other.style.caretColor = 'transparent' }").await?;

            let browser = session.live().await?.unwrap();
            let target = session.current(&browser).await?.unwrap();
            let expected = Page::connect(&target).await?.screenshot().await?;

            let request = site.request(site.passwords()).await?;
            session.run(&["tab-new", "about:blank"]).await?;

            let mut watcher = site.watch(Some(request.id)).await?;
            let frame = next_frame(&mut watcher).await?;
            assert_eq!(frame["origin"], site.origin);
            assert_eq!(frame["data"], expected);
            assert_eq!(frame["request"]["id"], request.id.to_string());
            assert_eq!(frame["request"]["status"], "pending");

            request.submit("fixture-only".into()).await?;
            tokio::time::timeout(Duration::from_secs(12), async {
                while next_frame(&mut watcher).await?["request"]["status"] != "applied" {}
                anyhow::Ok(())
            })
            .await??;

            let mut unknown = site.watch(Some(Uuid::new_v4())).await?;
            let expired = next_frame(&mut unknown).await?;
            assert_eq!(expired["kind"], "ended");
            assert!(expired["request"].is_null());
            Ok(())
        })
        .await
    }

    /// The CLI may report the dialog as this command's own failure.
    async fn ask(session: &Session) {
        let _ = evaluate(
            session,
            "() => { setTimeout(() => { if (confirm('Continue?')) alert('Done'); }) }",
        )
        .await;
    }

    async fn until(watcher: &mut Watcher, expected: impl Fn(&Value) -> bool) -> Result<Value> {
        tokio::time::timeout(Duration::from_secs(12), async {
            loop {
                let message = next_frame(watcher).await?;
                ensure!(message["kind"] != "ended", "The view ended");
                if expected(&message) {
                    return Ok(message);
                }
            }
        })
        .await?
    }
}
