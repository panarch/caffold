use super::commands::{require_codex_thread_client, task_cwd};
use crate::agent::codex::codex_installation;
use crate::agent::driver::reviewed_permission_option;
use crate::agent::{AgentError, PermissionModes};
use crate::app::decision_model::ReviewerOffer;
use crate::app::error::ApiError;
use crate::app::tasks::TaskState;
use axum::Json;
use axum::extract::{Query, State};
use serde::{Deserialize, Serialize};

use crate::agent::driver::{AgentInstallation, ModelOption};
use crate::task_store::TaskProvider;

/// One model, and which agent offers it.
///
/// Choosing a model is how a person chooses an agent, so the answer says which
/// agent each one belongs to and the choice is carried back on creation rather
/// than guessed at from the model's name.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgentModel {
    provider: &'static str,
    #[serde(flatten)]
    model: ModelOption,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgentModelsPayload {
    models: Vec<AgentModel>,
    /// Why the agent could not be asked, when it could not.
    unavailable: Option<String>,
    /// Whether the agent's executable is installed. An agent that answered
    /// is; one that could not be asked is checked the way the installations
    /// route checks it.
    installed: bool,
}

/// One agent and whether it is installed, as the menu-bar app lists it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgentInstallationEntry {
    provider: &'static str,
    /// The name a person reads, so that the menu-bar app keeps no list of
    /// agents of its own.
    name: &'static str,
    #[serde(flatten)]
    installation: AgentInstallation,
}

#[derive(Debug, Clone, Serialize)]
pub(super) struct AgentInstallationsPayload {
    agents: Vec<AgentInstallationEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgentModelsQuery {
    provider: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AgentPermissionsQuery {
    cwd: Option<String>,
    provider: Option<String>,
    /// The model chosen, when one has been. One agent's modes depend on it.
    model: Option<String>,
}

/// The models one agent offers.
///
/// Each agent is asked on a request of its own, so one that is slow to answer
/// holds back only its own list while the others' are already in use.
pub(super) async fn agent_models(
    State(state): State<TaskState>,
    Query(query): Query<AgentModelsQuery>,
) -> Result<Json<AgentModelsPayload>, ApiError> {
    let provider = query
        .provider
        .as_deref()
        .map(str::trim)
        .and_then(TaskProvider::from_name)
        .ok_or_else(|| ApiError::BadRequest {
            code: "unsupported_provider",
            message: "Caffold does not drive that agent.".to_string(),
        })?;
    let answer = match provider {
        TaskProvider::Codex => match state.detail.connection().await {
            Ok(connection) => connection
                .driver()
                .models()
                .await
                .map_err(|error| error.to_string()),
            Err(error) => Err(error.to_string()),
        },
        TaskProvider::Claude => state
            .task_runtime
            .claude()
            .models()
            .await
            .map_err(|error| error.to_string()),
        TaskProvider::Grok => state
            .task_runtime
            .grok()
            .models()
            .await
            .map_err(|error| error.to_string()),
        TaskProvider::Antigravity => state
            .task_runtime
            .antigravity()
            .models()
            .await
            .map_err(|error| error.to_string()),
        TaskProvider::Copilot => state
            .task_runtime
            .copilot()
            .models()
            .await
            .map_err(|error| error.to_string()),
    };

    Ok(Json(match answer {
        Ok(offered) => AgentModelsPayload {
            models: offered
                .into_iter()
                .map(|model| AgentModel {
                    provider: provider.as_str(),
                    model,
                })
                .collect(),
            unavailable: None,
            installed: true,
        },
        Err(message) => AgentModelsPayload {
            models: Vec::new(),
            unavailable: Some(message),
            installed: installation(&state, provider).await != AgentInstallation::NotInstalled,
        },
    }))
}

pub(super) async fn agent_permissions(
    State(state): State<TaskState>,
    Query(query): Query<AgentPermissionsQuery>,
) -> Result<Json<PermissionModes>, ApiError> {
    let cwd = task_cwd(&state, query.cwd.as_deref())?;
    let driver = match query.provider.as_deref().map(str::trim) {
        Some("claude") => {
            let claude = state.task_runtime.claude();
            let config_dir = claude
                .config_dir()
                .map_err(|error| ApiError::from(AgentError::from(error)))?;
            claude.driver(&cwd, config_dir)
        }
        Some("grok") => state.task_runtime.grok().driver(),
        Some("antigravity") => state.task_runtime.antigravity().driver(),
        Some("copilot") => state.task_runtime.copilot().driver(),
        None | Some("") | Some("codex") => require_codex_thread_client(&state).await?.driver(),
        Some(_) => {
            return Err(ApiError::BadRequest {
                code: "unsupported_provider",
                message: "Caffold does not drive that agent.".to_string(),
            });
        }
    };
    let model = query
        .model
        .as_deref()
        .map(str::trim)
        .filter(|model| !model.is_empty());
    let mut modes = driver
        .permission_modes(&cwd, model)
        .await
        .map_err(ApiError::from)?;
    offer_reviewed_mode(&mut modes, state.task_runtime.reviewer_offer());
    Ok(Json(modes))
}

/// Add the one mode Caffold answers under to the list the agent answered.
///
/// It goes before the first mode that gives up a protection, because the modes
/// that keep one read together and the dangerous ones belong at the end of any
/// list. Where exactly it sits among the safe ones is not something the agent
/// can be asked, since it is not the agent's mode.
fn offer_reviewed_mode(modes: &mut PermissionModes, offer: ReviewerOffer) {
    let at = modes
        .options
        .iter()
        .position(|option| option.dangerous)
        .unwrap_or(modes.options.len());
    modes
        .options
        .insert(at, reviewed_permission_option(offer.name, offer.available));
}

/// Every agent Caffold drives, and whether each is installed.
///
/// Every agent is asked at once and only about its executable, because the
/// menu-bar app asks again each time its menu opens.
pub(super) async fn agent_installations(
    State(state): State<TaskState>,
) -> Json<AgentInstallationsPayload> {
    let (codex, claude, grok, antigravity, copilot) = tokio::join!(
        installation(&state, TaskProvider::Codex),
        installation(&state, TaskProvider::Claude),
        installation(&state, TaskProvider::Grok),
        installation(&state, TaskProvider::Antigravity),
        installation(&state, TaskProvider::Copilot),
    );
    let agents = [
        (TaskProvider::Codex, codex),
        (TaskProvider::Claude, claude),
        (TaskProvider::Grok, grok),
        (TaskProvider::Antigravity, antigravity),
        (TaskProvider::Copilot, copilot),
    ]
    .into_iter()
    .map(|(provider, installation)| AgentInstallationEntry {
        provider: provider.as_str(),
        name: display_name(provider),
        installation,
    })
    .collect();
    Json(AgentInstallationsPayload { agents })
}

/// Whether one agent is installed, from the executable it would start for a
/// Task.
async fn installation(state: &TaskState, provider: TaskProvider) -> AgentInstallation {
    match provider {
        TaskProvider::Codex => codex_installation().await,
        TaskProvider::Claude => state.task_runtime.claude().installation().await,
        TaskProvider::Grok => state.task_runtime.grok().installation().await,
        TaskProvider::Antigravity => state.task_runtime.antigravity().installation().await,
        TaskProvider::Copilot => state.task_runtime.copilot().installation().await,
    }
}

fn display_name(provider: TaskProvider) -> &'static str {
    match provider {
        TaskProvider::Codex => "Codex",
        TaskProvider::Claude => "Claude",
        TaskProvider::Grok => "Grok",
        TaskProvider::Antigravity => "Antigravity",
        TaskProvider::Copilot => "GitHub Copilot",
    }
}

#[cfg(test)]
mod tests {
    use crate::agent::driver::{PermissionModeOption, REVIEWED_PERMISSION_MODE};

    use crate::agent::antigravity::AntigravityClient;
    use crate::agent::codex::CodexThreadClient;
    use crate::agent::codex::CodexThreadError;
    use crate::agent::codex::MockCodexResponse;
    use serde_json::json;

    use super::*;
    use crate::{
        app::tasks::routes::test_support::current_model_list_response, app::tasks::test_support::*,
        fs::RootedFs,
    };

    #[tokio::test]
    async fn the_models_are_asked_of_an_agent_caffold_drives() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;

        for provider in [None, Some("gemini")] {
            let answer = agent_models(
                State(state.clone()),
                Query(AgentModelsQuery {
                    provider: provider.map(str::to_string),
                }),
            )
            .await;
            assert!(
                matches!(
                    answer,
                    Err(ApiError::BadRequest {
                        code: "unsupported_provider",
                        ..
                    })
                ),
                "{provider:?}"
            );
        }
    }

    #[tokio::test]
    async fn asking_one_agent_leaves_the_others_unasked() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "model/list",
            current_model_list_response(),
        )]);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;

        // Antigravity answers from the catalog its Settings last read, which a
        // new data directory does not have yet.
        let Json(payload) = agent_models(State(state), asking("antigravity"))
            .await
            .unwrap();

        assert!(payload.models.is_empty());
        assert!(payload.unavailable.is_some());
        assert!(
            client
                .mock_requests()
                .await
                .iter()
                .all(|(method, _)| method != "model/list"),
            "Codex is not asked for its models"
        );
    }

    #[tokio::test]
    async fn a_model_arrives_saying_which_agent_offers_it() {
        // Choosing a model is how a person chooses an agent, so the answer has
        // to carry that and not leave the interface guessing from the name.
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "model/list",
            current_model_list_response(),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;

        let Json(payload) = agent_models(State(state), asking("codex")).await.unwrap();

        let codex = &payload.models;
        assert!(codex.iter().all(|offered| offered.provider == "codex"));
        assert_eq!(codex[0].model.model, "gpt-5.6-sol");
        assert_eq!(codex[0].model.display_name, "GPT-5.6-Sol");
        assert!(codex[0].model.is_default);
        assert!(codex[0].model.efforts.contains(&"xhigh".to_string()));
        assert_eq!(codex[0].model.default_effort.as_deref(), Some("low"));
        assert_eq!(
            codex[0]
                .model
                .speeds
                .iter()
                .map(|speed| speed.id.as_str())
                .collect::<Vec<_>>(),
            ["priority", "ultrafast"],
            "a model's faster tiers arrive under Codex's own names, in its order"
        );
    }

    #[tokio::test]
    async fn an_agent_that_cannot_be_asked_answers_with_its_reason() {
        // The interface names the agent and why, rather than leaving it absent.
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::error(
            "model/list",
            CodexThreadError::ProcessUnavailable,
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;

        let Json(payload) = agent_models(State(state), asking("codex")).await.unwrap();

        assert!(payload.models.is_empty());
        assert!(
            payload
                .unavailable
                .is_some_and(|message| !message.is_empty())
        );
    }

    #[tokio::test]
    async fn an_agent_that_answers_is_installed() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "model/list",
            current_model_list_response(),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;

        let Json(payload) = agent_models(State(state), asking("codex")).await.unwrap();

        assert!(payload.installed);
    }

    #[tokio::test]
    async fn an_agent_without_its_executable_answers_that_it_is_not_installed() {
        // The model menu leaves such an agent out rather than listing it as
        // failed.
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;

        let Json(payload) = agent_models(State(state), asking("copilot")).await.unwrap();

        assert!(payload.unavailable.is_some());
        assert!(!payload.installed);
    }

    #[tokio::test]
    async fn an_installed_agent_that_cannot_be_asked_answers_that_it_is_installed() {
        // An installation Caffold cannot run is still there to fix in Settings.
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_antigravity(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
            AntigravityClient::below_minimum_version(),
        )
        .await;

        let Json(payload) = agent_models(State(state), asking("antigravity"))
            .await
            .unwrap();

        assert!(payload.unavailable.is_some());
        assert!(payload.installed);
    }

    fn asking(provider: &str) -> Query<AgentModelsQuery> {
        Query(AgentModelsQuery {
            provider: Some(provider.to_string()),
        })
    }

    #[tokio::test]
    async fn codex_answers_the_shared_permissions_route_with_its_own_profiles() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![
            MockCodexResponse::ok(
                "permissionProfile/list",
                json!({
                    "data": [
                        {
                            "id": ":workspace",
                            "description": "Workspace access",
                            "allowed": true
                        },
                        {
                            "id": ":danger-full-access",
                            "description": "Full access",
                            "allowed": false
                        }
                    ],
                    "nextCursor": null
                }),
            ),
            MockCodexResponse::ok(
                "config/read",
                json!({
                    "config": {
                        "approval_policy": "on-request",
                        "approvals_reviewer": "auto_review",
                        "sandbox_mode": "workspace-write"
                    },
                    "origins": {},
                    "layers": null
                }),
            ),
        ]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;

        let Json(response) = agent_permissions(
            State(state),
            Query(AgentPermissionsQuery {
                cwd: None,
                provider: None,
                model: None,
            }),
        )
        .await
        .unwrap();

        assert_eq!(response.default_mode, "approveForMe");
        assert!(
            !response.fixed_when_conversation_starts,
            "this agent can still change the mode between turns"
        );
        // Three choices share the workspace profile and differ by who reviews —
        // a person, Codex, then Caffold — so full access is the only one a
        // forbidden profile can withhold. Nothing is configured for Caffold's
        // reviewer in this test, so its mode is offered and withheld.
        assert_eq!(
            response
                .options
                .iter()
                .map(|option| (option.mode.as_str(), option.allowed, option.dangerous))
                .collect::<Vec<_>>(),
            vec![
                ("askForApproval", true, false),
                ("approveForMe", true, false),
                (REVIEWED_PERMISSION_MODE, false, false),
                ("fullAccess", false, true),
            ]
        );
        assert!(
            response
                .options
                .iter()
                .all(|option| !option.label.is_empty() && !option.description.is_empty()),
            "a mode reaches the interface already named"
        );
    }

    fn mode(name: &str, dangerous: bool) -> PermissionModeOption {
        PermissionModeOption {
            mode: name.to_string(),
            label: name.to_string(),
            description: String::new(),
            allowed: true,
            unavailable_reason: None,
            dangerous,
        }
    }

    fn offered(options: Vec<PermissionModeOption>, available: bool) -> Vec<(String, bool)> {
        let mut modes = PermissionModes {
            default_mode: "default".to_string(),
            options,
            fixed_when_conversation_starts: false,
        };
        offer_reviewed_mode(
            &mut modes,
            ReviewerOffer {
                name: "Jev",
                available,
            },
        );
        modes
            .options
            .into_iter()
            .map(|option| (option.mode, option.allowed))
            .collect()
    }

    #[test]
    fn the_reviewed_mode_sits_with_the_modes_that_keep_a_protection() {
        assert_eq!(
            offered(
                vec![
                    mode("default", false),
                    mode("acceptEdits", false),
                    mode("bypassPermissions", true)
                ],
                true,
            ),
            vec![
                ("default".to_string(), true),
                ("acceptEdits".to_string(), true),
                (REVIEWED_PERMISSION_MODE.to_string(), true),
                ("bypassPermissions".to_string(), true),
            ]
        );
    }

    #[test]
    fn a_list_without_a_dangerous_mode_still_offers_it() {
        assert_eq!(
            offered(vec![mode("ask", false)], true),
            vec![
                ("ask".to_string(), true),
                (REVIEWED_PERMISSION_MODE.to_string(), true),
            ]
        );
    }

    #[test]
    fn nothing_configured_leaves_it_visible_but_withheld_with_a_reason() {
        let mut modes = PermissionModes {
            default_mode: "ask".to_string(),
            options: vec![mode("ask", false)],
            fixed_when_conversation_starts: false,
        };

        offer_reviewed_mode(&mut modes, ReviewerOffer::unconfigured());

        let reviewed = modes
            .options
            .iter()
            .find(|option| option.mode == REVIEWED_PERMISSION_MODE)
            .expect("the mode is offered even with nothing configured");
        assert!(!reviewed.allowed);
        assert!(
            reviewed
                .unavailable_reason
                .as_deref()
                .is_some_and(|reason| reason.contains("Settings \u{2192} Approval Model")),
            "{:?}",
            reviewed.unavailable_reason
        );
        assert!(!reviewed.dangerous);
    }

    #[test]
    fn the_description_names_the_chosen_model() {
        let mut modes = PermissionModes {
            default_mode: "ask".to_string(),
            options: vec![mode("ask", false)],
            fixed_when_conversation_starts: false,
        };

        offer_reviewed_mode(
            &mut modes,
            ReviewerOffer {
                name: "OpenAI",
                available: true,
            },
        );

        let reviewed = modes
            .options
            .iter()
            .find(|option| option.mode == REVIEWED_PERMISSION_MODE)
            .unwrap();
        assert_eq!(reviewed.label, "Caffold decides");
        assert_eq!(
            reviewed.description,
            "Asks about everything. OpenAI allows the routine ones."
        );
        assert!(reviewed.allowed);
        assert_eq!(reviewed.unavailable_reason, None);
    }

    #[test]
    fn an_installation_arrives_as_a_state_beside_the_agent_it_belongs_to() {
        let entry = |installation| {
            serde_json::to_value(AgentInstallationEntry {
                provider: "grok",
                name: "Grok",
                installation,
            })
            .unwrap()
        };
        assert_eq!(
            entry(AgentInstallation::Ready {
                version: "grok 1.0.100 (a43f92cc35ed) [alpha]".to_string()
            }),
            json!({
                "provider": "grok",
                "name": "Grok",
                "state": "ready",
                "version": "grok 1.0.100 (a43f92cc35ed) [alpha]",
            })
        );
        assert_eq!(
            entry(AgentInstallation::NotInstalled),
            json!({ "provider": "grok", "name": "Grok", "state": "notInstalled" })
        );
        assert_eq!(
            entry(AgentInstallation::Unavailable { version: None }),
            json!({ "provider": "grok", "name": "Grok", "state": "unavailable" })
        );
        assert_eq!(
            entry(AgentInstallation::Unavailable {
                version: Some("1.4.5".to_string())
            }),
            json!({
                "provider": "grok",
                "name": "Grok",
                "state": "unavailable",
                "version": "1.4.5",
            })
        );
    }

    #[tokio::test]
    async fn every_agent_is_listed_in_order_whether_or_not_it_is_installed() {
        use axum::body::{Body, to_bytes};
        use axum::http::{Request, StatusCode};
        use tower::ServiceExt;

        use crate::app::tasks::routes::router;

        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(Vec::new()),
        )
        .await;

        let response = router(state)
            .oneshot(
                Request::get("/api/agent/installations")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
        let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let agents = payload["agents"].as_array().unwrap();
        assert_eq!(
            agents
                .iter()
                .map(|agent| (agent["provider"].as_str(), agent["name"].as_str()))
                .collect::<Vec<_>>(),
            [
                (Some("codex"), Some("Codex")),
                (Some("claude"), Some("Claude")),
                (Some("grok"), Some("Grok")),
                (Some("antigravity"), Some("Antigravity")),
                (Some("copilot"), Some("GitHub Copilot")),
            ]
        );
        // Which agents this machine has installed is the machine's business;
        // that each one answers in one of the three states is not.
        for agent in agents {
            assert!(
                ["ready", "notInstalled", "unavailable"]
                    .contains(&agent["state"].as_str().unwrap()),
                "{agent}"
            );
        }
    }
}
