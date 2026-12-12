//! The browser and its tab selection belong to Playwright. Observers own only
//! their CDP connection, which is dropped when their socket disconnects.

use super::{
    BrowserUse, Request,
    cdp::Page,
    cli::{Browser, Session, Target},
};
use anyhow::{Context, Result, ensure};
use axum::extract::ws::{Message, WebSocket};
use serde::Serialize;
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::time::{Instant, MissedTickBehavior};
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum StreamEnd {
    Empty,
    Ended,
}

impl BrowserUse {
    pub(in crate::app) async fn watch(
        &self,
        task: String,
        id: Option<Uuid>,
        mut socket: WebSocket,
    ) {
        let pinned = id.and_then(|id| self.requests.get(&task, id));
        let end = if id.is_some() && pinned.is_none() {
            StreamEnd::Ended
        } else {
            self.frames(&task, pinned.as_ref(), &mut socket)
                .await
                .unwrap_or(StreamEnd::Ended)
        };

        let _ = socket
            .send(Message::Text(
                json!({ "kind": end, "request": pinned.map(|r| r.info()) })
                    .to_string()
                    .into(),
            ))
            .await;
        let _ = socket.send(Message::Close(None)).await;
    }

    async fn frames(
        &self,
        task: &str,
        pinned: Option<&Arc<Request>>,
        socket: &mut WebSocket,
    ) -> Result<StreamEnd> {
        let session = self.session(task);
        let Some(browser) = session.live().await? else {
            ensure!(pinned.is_none(), "Browser ended");
            return Ok(StreamEnd::Empty);
        };

        let Some(target) = selection(&session, &browser, pinned, None).await? else {
            return Ok(StreamEnd::Empty);
        };
        let page = Page::connect(&target).await?;
        let mut current = (target, page);
        let mut last_request: Option<Arc<Request>> = None;
        let mut selection_at = Instant::now() + Duration::from_secs(1);
        let mut tick = tokio::time::interval(Duration::from_millis(350));
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);

        loop {
            tokio::select! {
                message = socket.recv() => match message {
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => return Ok(StreamEnd::Ended),
                },
                _ = tick.tick() => {}
            }

            if Instant::now() >= selection_at {
                ensure!(
                    session.live().await?.as_ref() == Some(&browser),
                    "Browser ended"
                );
                let selected = selection(&session, &browser, pinned, Some(&current.0))
                    .await?
                    .context("Tab ended")?;
                if selected != current.0 {
                    let page = Page::connect(&selected).await?;
                    current = (selected, page);
                }
                selection_at = Instant::now() + Duration::from_secs(1);
            }

            let (target, page) = &mut current;
            let doc = page.document().await?;
            let request = pinned
                .cloned()
                .or_else(|| self.requests.pending(task, target))
                .or_else(|| {
                    last_request
                        .as_ref()
                        .filter(|r| r.target() == target && r.matches_document(&doc))
                        .cloned()
                });

            if let Some(r) = &request {
                r.observe(&doc);
                if pinned.is_some() && !r.matches_document(&doc) {
                    return Ok(StreamEnd::Ended);
                }
            }
            last_request = request.clone();

            let image = page.screenshot().await?;
            if page.document().await? != doc {
                continue;
            }

            socket
                .send(Message::Text(
                    json!({
                        "kind": "frame",
                        "origin": doc.origin,
                        "data": image,
                        "request": request.as_ref().map(|r| r.info())
                    })
                    .to_string()
                    .into(),
                ))
                .await?;
        }
    }
}

async fn selection(
    session: &Session,
    browser: &Browser,
    pinned: Option<&Arc<Request>>,
    previous: Option<&Target>,
) -> Result<Option<Target>> {
    if let Some(request) = pinned {
        let target = request.target();
        ensure!(&target.browser == browser, "Browser changed");
        return Ok(Some(target.clone()));
    }

    if let Some(previous) = previous {
        let mut observer = Page::browser(browser).await?;
        ensure!(
            observer.pages().await?.contains(&previous.page),
            "Watched tab closed"
        );
    }

    Ok(session.current(browser).await?)
}

#[cfg(test)]
mod tests {
    use super::super::tests::{evaluate, next_frame, with_portal};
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

            session.run(&["tab-new", "about:blank"]).await?;
            tokio::time::timeout(Duration::from_secs(12), async {
                while next_frame(&mut watcher).await?["origin"] != "null" {}
                anyhow::Ok(())
            })
            .await??;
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
}
