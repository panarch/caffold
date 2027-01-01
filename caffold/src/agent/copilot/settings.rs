//! Query the CLI under its signed-in account and the policy applying to this directory.

use super::{
    CopilotClient, CopilotStatus, connect, installation, permission::PendingPermissions, sdk_error,
};
use crate::agent::{
    AgentError, NORMAL_SPEED, PermissionModes, TurnOptions, TurnRejected,
    driver::{
        AgentInstallation, ModelOption, PermissionModeOption, REVIEWED_PERMISSION_MODE, bounded,
    },
    runner::RunnerStatus,
};
use copilot_sdk::CreateSessionOptions;
use std::{
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::time::timeout;

impl CopilotClient {
    pub(crate) async fn installation(&self) -> AgentInstallation {
        if self.inner.enabled {
            installation::installation().await
        } else {
            AgentInstallation::NotInstalled
        }
    }

    pub(crate) async fn status(&self) -> CopilotStatus {
        installation::status_for(self.program().ok(), self.runtime_status().await).await
    }

    pub(crate) async fn runtime_status(&self) -> RunnerStatus {
        let restarting = self.inner.runtime_gate.try_read().is_err();
        self.inner.runner.settings_status(restarting).await
    }

    pub(crate) async fn models(&self) -> Result<Vec<ModelOption>, AgentError> {
        let mut catalog = self.inner.catalog.lock().await;
        if let Some((fetched, models)) = &*catalog
            && fetched.elapsed() < Duration::from_secs(60)
        {
            return Ok(models.clone());
        }

        let models = read_models(&self.program()?, Duration::from_secs(30)).await?;
        *catalog = Some((Instant::now(), models.clone()));
        Ok(models)
    }

    pub(crate) async fn accept_options(
        &self,
        options: &TurnOptions,
    ) -> Result<TurnOptions, TurnRejected> {
        let models = self.models().await.map_err(TurnRejected::Unavailable)?;
        let model = bounded(options.model.as_deref(), 128).ok_or(TurnRejected::Model)?;
        let chosen = match &model {
            Some(id) => Some(
                models
                    .iter()
                    .find(|model| &model.model == id)
                    .ok_or(TurnRejected::Model)?,
            ),
            None => None,
        };

        let effort = bounded(options.effort.as_deref(), 64).ok_or(TurnRejected::Effort)?;
        if let Some(effort) = &effort
            && !chosen.map_or_else(
                || {
                    models
                        .iter()
                        .any(|model| model.reasoning.efforts().contains(effort))
                },
                |model| model.reasoning.efforts().contains(effort),
            )
        {
            return Err(TurnRejected::Effort);
        }

        let mode = options.permission_mode.as_deref().unwrap_or("manual");
        if !matches!(
            mode,
            "manual" | "assisted" | "allow-all" | REVIEWED_PERMISSION_MODE
        ) {
            return Err(TurnRejected::Unavailable(AgentError::Held(
                "Unknown Copilot permission mode.".into(),
            )));
        }

        Ok(TurnOptions {
            model,
            effort,
            speed: NORMAL_SPEED.into(),
            permission_mode: Some(mode.into()),
        })
    }

    pub(crate) async fn permission_modes(&self, cwd: &str) -> Result<PermissionModes, AgentError> {
        let reader = self.reader().await?;
        let id = uuid::Uuid::new_v4().to_string();
        let options = CreateSessionOptions::default()
            .with_session_id(id.clone())
            .with_working_directory(cwd)
            .with_github(|github| github.with_fetch_managed_settings(true))
            .with_permissions(|permissions| {
                permissions.with_on_request(Arc::new(PendingPermissions))
            });
        let session = reader.create_session(options).await.map_err(sdk_error)?;
        if session.id().as_str() != id {
            return Err(AgentError::Failed(
                "Copilot returned an unexpected settings session.".into(),
            ));
        }

        let caps = session.rpc().permissions().get_capabilities().await;
        session.disconnect().await.map_err(sdk_error)?;
        reader
            .delete_session(session.id())
            .await
            .map_err(sdk_error)?;

        let caps = caps.map_err(sdk_error)?;
        let options = [
            (
                "manual",
                "Manual",
                "Ask when Copilot needs permission.",
                true,
                false,
            ),
            (
                "assisted",
                "Assisted",
                "Let Copilot assess tool requests.",
                caps.assisted_approval,
                false,
            ),
            (
                "allow-all",
                "Allow all",
                "Allow all tool requests.",
                caps.bypass_permissions,
                true,
            ),
        ]
        .into_iter()
        .map(
            |(id, label, description, allowed, dangerous)| PermissionModeOption {
                mode: id.into(),
                label: label.into(),
                description: description.into(),
                allowed,
                dangerous,
                unavailable_reason: (!allowed).then(|| "Disabled by Copilot policy.".into()),
            },
        )
        .collect();
        Ok(PermissionModes {
            default_mode: "manual".into(),
            options,
            fixed_when_conversation_starts: false,
        })
    }
}

/// What the signed-in account offers, asked of a CLI started for the question.
///
/// The SDK waits for an answer however long it takes, and the model list waits
/// for every agent, so a CLI that never answers is given up on after `limit`.
async fn read_models(program: &Path, limit: Duration) -> Result<Vec<ModelOption>, AgentError> {
    let read = async {
        let reader = connect(program).await?;
        let auth = reader.get_auth_status().await.map_err(sdk_error)?;
        if !auth.is_authenticated {
            return Err(AgentError::Held(
                "Sign in to GitHub with copilot login.".into(),
            ));
        }
        Ok(reader
            .list_models()
            .await
            .map_err(sdk_error)?
            .into_iter()
            .filter_map(installation::model_option)
            .collect())
    };
    timeout(limit, read).await.unwrap_or_else(|_| {
        Err(AgentError::TimedOut(
            "Copilot CLI did not answer in time.".into(),
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use copilot_sdk::Model;

    #[tokio::test]
    async fn an_inline_effort_belongs_only_to_the_model_that_offers_it() {
        let client = CopilotClient::uninstalled();
        let adjustable = installation::model_option(Model {
            id: "adjustable".into(),
            supported_reasoning_efforts: Some(vec!["low".into(), "high".into()]),
            default_reasoning_effort: Some("low".into()),
            ..Model::default()
        })
        .unwrap();
        let fixed = installation::model_option(Model {
            id: "fixed".into(),
            ..Model::default()
        })
        .unwrap();

        assert_eq!(adjustable.reasoning.default_effort(), Some("low"));
        assert!(!fixed.reasoning.is_deferred());
        *client.inner.catalog.lock().await = Some((Instant::now(), vec![adjustable, fixed]));

        let mut options = TurnOptions {
            effort: Some("high".into()),
            ..TurnOptions::default()
        };
        assert!(client.accept_options(&options).await.is_ok());

        options.model = Some("fixed".into());
        assert!(matches!(
            client.accept_options(&options).await,
            Err(TurnRejected::Effort)
        ));
    }

    #[tokio::test]
    async fn models_stop_waiting_for_a_cli_that_never_answers() {
        let copilot = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/agent/copilot/settings/fixtures/fake-copilot-hang");

        // Long enough for a CLI that failed to start to be seen failing, so
        // only one still silent at the limit can end the read as timed out.
        let read = timeout(
            Duration::from_secs(10),
            read_models(&copilot, Duration::from_secs(1)),
        )
        .await
        .expect("the read ends at its own limit");

        assert!(matches!(read, Err(AgentError::TimedOut(_))), "{read:?}");
    }
}
