//! A verified connection to a managed Chrome generation and, optionally, one page.

use super::cli::{Browser, Target};
use anyhow::{Context, Result, ensure};
use futures_util::{FutureExt, SinkExt, StreamExt};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};
use url::Url;

pub(super) struct Page {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
    sequence: u64,
    session: Option<String>,
    dialog: Option<String>,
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
            dialog: None,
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

    /// Connects and listens for native dialogs. Chrome does not announce one
    /// that is already open, and leaves this command unanswered until it closes.
    pub async fn watch(target: &Target) -> Result<Self> {
        let mut page = Self::connect(target).await?;
        page.send("Page.enable", json!({})).await?;
        Ok(page)
    }

    /// The message of the dialog that blocks this watched page.
    pub fn dialog(&self) -> Option<&str> {
        self.dialog.as_deref()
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
            blank: url.as_str() == "about:blank",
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

    /// Fails without waiting for a reply while a dialog blocks the page.
    pub async fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        while let Some(message) = self.socket.next().now_or_never() {
            self.receive(message.context("Browser disconnected")??)?;
        }

        timeout(Duration::from_secs(5), async {
            ensure!(self.dialog.is_none(), "Page blocked by a dialog");
            self.send(method, params).await?;

            while let Some(message) = self.socket.next().await {
                let reply = self.receive(message?)?;
                if reply["id"].as_u64() == Some(self.sequence) {
                    return reply
                        .get("result")
                        .cloned()
                        .context("Browser operation unavailable");
                }
                ensure!(self.dialog.is_none(), "Page blocked by a dialog");
            }
            anyhow::bail!("Browser disconnected")
        })
        .await?
    }

    async fn send(&mut self, method: &str, params: Value) -> Result<()> {
        self.sequence += 1;
        let mut command = json!({
            "id": self.sequence,
            "method": method,
            "params": params
        });
        if let Some(id) = &self.session {
            command["sessionId"] = json!(id);
        }

        self.socket
            .send(Message::Text(command.to_string().into()))
            .await?;
        Ok(())
    }

    fn receive(&mut self, message: Message) -> Result<Value> {
        let Message::Text(text) = message else {
            return Ok(Value::Null);
        };
        let message: Value = serde_json::from_str(&text)?;
        let params = &message["params"];

        match message["method"].as_str() {
            Some("Page.javascriptDialogOpening") => {
                let text = params["message"].as_str().unwrap_or_default();
                self.dialog = Some(text.to_owned());
            }
            Some("Page.javascriptDialogClosed") => self.dialog = None,
            Some("Target.detachedFromTarget")
                if self.session.as_deref() == params["sessionId"].as_str() =>
            {
                self.dialog = None;
                anyhow::bail!("Tab closed");
            }
            _ => {}
        }
        Ok(message)
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Document {
    pub frame: String,
    pub loader: String,
    pub origin: String,
    pub blank: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;
    use tokio_tungstenite::accept_async;
    use uuid::Uuid;

    const TAB: &str = "0123456789ABCDEF0123456789ABCDEF";

    /// The Chrome end of a watched page, past its connection commands.
    struct Chrome(WebSocketStream<TcpStream>);

    impl Chrome {
        async fn command(&mut self, method: &str) -> u64 {
            let message = self.0.next().await.unwrap().unwrap();
            let command: Value = serde_json::from_str(message.to_text().unwrap()).unwrap();
            assert_eq!(command["method"], method);
            command["id"].as_u64().unwrap()
        }

        async fn send(&mut self, message: Value) {
            let message = Message::Text(message.to_string().into());
            self.0.send(message).await.unwrap();
        }

        async fn open(&mut self, text: &str) {
            self.send(json!({
                "method": "Page.javascriptDialogOpening",
                "sessionId": "page",
                "params": { "type": "confirm", "message": text }
            }))
            .await;
        }

        async fn close(&mut self) {
            self.send(json!({
                "method": "Page.javascriptDialogClosed",
                "sessionId": "page",
                "params": { "result": true }
            }))
            .await;
        }

        async fn document(&mut self, id: u64, url: &str) {
            let frame = json!({ "id": "main", "loaderId": "loader", "url": url });
            self.send(json!({ "id": id, "result": { "frameTree": { "frame": frame } } }))
                .await;
        }
    }

    async fn watched() -> (Page, Chrome) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target = Target {
            browser: Browser {
                port: listener.local_addr().unwrap().port(),
                generation: Uuid::new_v4(),
                owner: "cb-fixture".into(),
            },
            page: TAB.into(),
        };

        let accept = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut chrome = Chrome(accept_async(stream).await.unwrap());

            let id = chrome.command("Browser.getBrowserCommandLine").await;
            let arguments = ["--caffold-browser-session=cb-fixture"];
            chrome
                .send(json!({ "id": id, "result": { "arguments": arguments } }))
                .await;

            let id = chrome.command("Target.attachToTarget").await;
            chrome
                .send(json!({ "id": id, "result": { "sessionId": "page" } }))
                .await;

            chrome.command("Page.enable").await;
            chrome
        };
        let (page, chrome) = tokio::join!(Page::watch(&target), accept);
        (page.unwrap(), chrome)
    }

    #[tokio::test]
    async fn a_dialog_interrupts_the_page_until_it_closes() {
        let (mut page, mut chrome) = watched().await;

        let (blocked, stale) = tokio::join!(page.document(), async {
            let id = chrome.command("Page.getFrameTree").await;
            chrome.open("Continue?").await;
            id
        });
        assert_eq!(
            blocked.err().unwrap().to_string(),
            "Page blocked by a dialog"
        );
        assert_eq!(page.dialog(), Some("Continue?"));

        // Accepting the first dialog opens another before the page can answer.
        chrome.close().await;
        chrome.open("Done").await;
        while page.dialog() == Some("Continue?") {
            assert!(page.document().await.is_err());
            tokio::task::yield_now().await;
        }
        assert_eq!(page.dialog(), Some("Done"));

        chrome.close().await;
        chrome.document(stale, "https://old.example.test/").await;
        let current = async {
            loop {
                if let Ok(document) = page.document().await {
                    break document;
                }
                tokio::task::yield_now().await;
            }
        };
        // A request may also have gone out between the two dialogs.
        let answers = async {
            loop {
                let id = chrome.command("Page.getFrameTree").await;
                chrome.document(id, "https://new.example.test/").await;
            }
        };
        let document = tokio::select! {
            document = timeout(Duration::from_secs(10), current) => {
                document.expect("The page stayed blocked")
            }
            () = answers => unreachable!(),
        };
        assert_eq!(document.origin, "https://new.example.test");
        assert_eq!(page.dialog(), None);
    }

    #[tokio::test]
    async fn closing_the_tab_discards_its_dialog() {
        let (mut page, mut chrome) = watched().await;

        let (result, _) = tokio::join!(page.document(), async {
            chrome.command("Page.getFrameTree").await;
            chrome.open("Leave?").await;
        });
        assert!(result.is_err());
        assert_eq!(page.dialog(), Some("Leave?"));

        chrome
            .send(json!({
                "method": "Target.detachedFromTarget",
                "params": { "sessionId": "page", "targetId": TAB }
            }))
            .await;
        while page.document().await.err().unwrap().to_string() != "Tab closed" {
            tokio::task::yield_now().await;
        }
        assert_eq!(page.dialog(), None);
    }
}
