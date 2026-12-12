//! A verified connection to a managed Chrome generation and, optionally, one page.

use super::cli::{Browser, Target};
use anyhow::{Context, Result, ensure};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};
use url::Url;

pub(super) struct Page {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
    sequence: u64,
    session: Option<String>,
}

impl Page {
    pub async fn browser(browser: &Browser) -> Result<Self> {
        let address = format!(
            "ws://127.0.0.1:{}/devtools/browser/{}",
            browser.port, browser.generation
        );
        let (socket, _) = timeout(Duration::from_secs(3), connect_async(address)).await??;
        let mut page = Self {
            socket,
            sequence: 0,
            session: None,
        };

        let info = page
            .call("Browser.getBrowserCommandLine", json!({}))
            .await?;
        let marker = format!("--caffold-browser-session={}", browser.owner);
        ensure!(
            info["arguments"]
                .as_array()
                .is_some_and(|args| args.iter().any(|arg| arg.as_str() == Some(&marker))),
            "Browser generation changed"
        );
        Ok(page)
    }

    pub async fn connect(target: &Target) -> Result<Self> {
        let mut page = Self::browser(&target.browser).await?;
        let reply = page
            .call(
                "Target.attachToTarget",
                json!({ "targetId": target.page, "flatten": true }),
            )
            .await?;

        page.session = Some(
            reply["sessionId"]
                .as_str()
                .context("Tab closed")?
                .to_owned(),
        );
        Ok(page)
    }

    pub async fn pages(&mut self) -> Result<Vec<String>> {
        let reply = self.call("Target.getTargets", json!({})).await?;
        Ok(reply["targetInfos"]
            .as_array()
            .context("Missing targets")?
            .iter()
            .filter(|t| t["type"] == "page" && t["subtype"].is_null())
            .filter_map(|t| t["targetId"].as_str().map(str::to_owned))
            .collect())
    }

    pub async fn document(&mut self) -> Result<Document> {
        let reply = self.call("Page.getFrameTree", json!({})).await?;
        let frame = &reply["frameTree"]["frame"];
        let url = Url::parse(frame["url"].as_str().context("Missing page URL")?)?;
        Ok(Document {
            frame: frame["id"].as_str().context("Missing frame")?.to_owned(),
            loader: frame["loaderId"]
                .as_str()
                .context("Missing document")?
                .to_owned(),
            origin: url.origin().ascii_serialization(),
        })
    }

    pub async fn screenshot(&mut self) -> Result<String> {
        let result = self
            .call(
                "Page.captureScreenshot",
                json!({ "format": "jpeg", "quality": 84, "captureBeyondViewport": false }),
            )
            .await?;
        Ok(result["data"]
            .as_str()
            .context("Missing screenshot")?
            .to_owned())
    }

    pub async fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        self.sequence += 1;
        let mut command = json!({
            "id": self.sequence,
            "method": method,
            "params": params
        });
        if let Some(id) = &self.session {
            command["sessionId"] = json!(id);
        }

        timeout(Duration::from_secs(5), async {
            self.socket
                .send(Message::Text(command.to_string().into()))
                .await?;

            while let Some(message) = self.socket.next().await {
                if let Message::Text(text) = message? {
                    let reply: Value = serde_json::from_str(&text)?;
                    if reply["id"].as_u64() == Some(self.sequence) {
                        return reply
                            .get("result")
                            .cloned()
                            .context("Browser operation unavailable");
                    }

                    if reply["method"] == "Target.detachedFromTarget"
                        && self.session.as_deref() == reply["params"]["sessionId"].as_str()
                    {
                        anyhow::bail!("Tab closed");
                    }
                }
            }
            anyhow::bail!("Browser disconnected")
        })
        .await?
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Document {
    pub frame: String,
    pub loader: String,
    pub origin: String,
}
