use super::Outcome;
use crate::{
    agent::browser_tools::{SecretInput, SecretTarget},
    app::browser_use::{
        cdp::{Document, Page},
        cli::Target,
    },
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

pub(super) struct Binding {
    page: Page,
    object: String,
}

impl Binding {
    pub(super) async fn prepare(target: &Target, spec: &SecretInput) -> Result<(Document, Self)> {
        ensure!(spec.validate(), "Invalid request");
        let mut page = Page::connect(target).await?;
        let document = page.document().await?;
        ensure!(document.origin == spec.origin, "Origin changed");

        let world = page
            .call(
                "Page.createIsolatedWorld",
                json!({ "frameId": document.frame, "worldName": "caffold-input" }),
            )
            .await?;

        let result = page
            .call(
                "Runtime.callFunctionOn",
                json!({
                    "executionContextId": world["executionContextId"],
                    "functionDeclaration": include_str!("binding.js"),
                    "arguments": [{"value": spec.target}, {"value": spec.origin}]
                }),
            )
            .await?;

        let object = result["result"]["objectId"]
            .as_str()
            .context("Input unavailable")?
            .to_owned();
        ensure!(
            result["exceptionDetails"].is_null() && page.document().await? == document,
            "Document changed"
        );

        Ok((document, Self { page, object }))
    }

    pub(super) async fn apply(
        mut self,
        spec: &SecretInput,
        document: &Document,
        value: &str,
        live: impl Fn() -> bool,
    ) -> Outcome {
        match &spec.target {
            SecretTarget::Password { .. } => self.enter(json!(value), document, &live).await,

            SecretTarget::Keypad { .. } => {
                for (index, digit) in value.bytes().enumerate() {
                    let outcome = self.enter(json!(digit - b'0'), document, &live).await;
                    if outcome != Outcome::Applied {
                        return if index == 0 {
                            outcome
                        } else {
                            Outcome::Incomplete
                        };
                    }
                }
                Outcome::Applied
            }
        }
    }

    async fn enter(
        &mut self,
        value: Value,
        document: &Document,
        live: &impl Fn() -> bool,
    ) -> Outcome {
        if self.page.document().await.ok().as_ref() != Some(document) || !live() {
            return Outcome::Expired;
        }

        let result = self
            .page
            .call(
                "Runtime.callFunctionOn",
                json!({
                    "objectId": self.object,
                    "functionDeclaration": "function(value) { return this.apply(value); }",
                    "arguments": [{"value": value}],
                    "returnByValue": true
                }),
            )
            .await;

        result
            .ok()
            .and_then(|r| r["result"]["value"].as_str().and_then(Outcome::parse))
            .unwrap_or(Outcome::Incomplete)
    }
}
