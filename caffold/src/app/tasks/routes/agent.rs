use super::commands::task_cwd;
use super::store::task_store_get;
use crate::agent::{PermissionModes, driver::ModelReasoning};
use crate::app::error::ApiError;
use crate::app::tasks::TaskState;
use crate::app::tasks::runtime::{AgentInstallationsPayload, AgentModelsPayload};
use axum::extract::{Query, State};
use axum::{Json, Router, routing::get};
use serde::Deserialize;

use crate::task_store::TaskProvider;

pub(super) fn router() -> Router<TaskState> {
    Router::new()
        .route("/api/agent/models", get(agent_models))
        .route("/api/agent/efforts", get(agent_efforts))
        .route("/api/agent/permissions", get(agent_permissions))
        .route("/api/agent/installations", get(agent_installations))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentEffortsQuery {
    provider: Option<String>,
    task_id: Option<String>,
    model: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentModelsQuery {
    provider: Option<String>,
    task_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentPermissionsQuery {
    cwd: Option<String>,
    provider: Option<String>,
    task_id: Option<String>,
    /// The model chosen, when one has been. One agent's modes depend on it.
    model: Option<String>,
}

/// The models one agent offers.
///
/// Each agent is asked on a request of its own, so one that is slow to answer
/// holds back only its own list while the others' are already in use.
async fn agent_models(
    State(state): State<TaskState>,
    Query(query): Query<AgentModelsQuery>,
) -> Result<Json<AgentModelsPayload>, ApiError> {
    let provider = requested_provider(query.provider.as_deref())?;
    let task = task_for_agent(&state, provider, query.task_id).await?;
    Ok(Json(
        state
            .task_runtime
            .agent_models_for(provider, task.as_deref())
            .await,
    ))
}

async fn agent_efforts(
    State(state): State<TaskState>,
    Query(query): Query<AgentEffortsQuery>,
) -> Result<Json<ModelReasoning>, ApiError> {
    let provider = requested_provider(query.provider.as_deref())?;
    let model = query
        .model
        .as_deref()
        .filter(|name| !name.trim().is_empty())
        .ok_or_else(|| ApiError::BadRequest {
            code: "missing_model",
            message: "Choose a model to check its reasoning levels.".into(),
        })?;
    let task = task_for_agent(&state, provider, query.task_id).await?;

    state
        .task_runtime
        .agent_reasoning_for(provider, task.as_deref(), model)
        .await
        .map(Json)
}

async fn agent_permissions(
    State(state): State<TaskState>,
    Query(query): Query<AgentPermissionsQuery>,
) -> Result<Json<PermissionModes>, ApiError> {
    let cwd = task_cwd(&state, query.cwd.as_deref())?;
    let name = query
        .provider
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("codex");
    let provider = requested_provider(Some(name))?;
    let task = task_for_agent(&state, provider, query.task_id).await?;
    let model = query
        .model
        .as_deref()
        .map(str::trim)
        .filter(|model| !model.is_empty());
    Ok(Json(
        state
            .task_runtime
            .agent_permissions_for(provider, &cwd, model, task.as_deref())
            .await?,
    ))
}

/// Every agent Caffold drives, and whether each is installed.
///
/// Every agent is asked at once and only about its executable, because the
/// menu-bar app asks again each time its menu opens.
async fn agent_installations(State(state): State<TaskState>) -> Json<AgentInstallationsPayload> {
    Json(state.task_runtime.agent_installations().await)
}

fn requested_provider(name: Option<&str>) -> Result<TaskProvider, ApiError> {
    name.map(str::trim)
        .and_then(TaskProvider::from_name)
        .ok_or_else(|| ApiError::BadRequest {
            code: "unsupported_provider",
            message: "Caffold does not drive that agent.".into(),
        })
}

// The picker asks every agent from the same Task. Handoff candidates
// offer their ordinary choices without opening the source conversation.
async fn task_for_agent(
    state: &TaskState,
    provider: TaskProvider,
    task: Option<String>,
) -> Result<Option<String>, ApiError> {
    let Some(id) = task else { return Ok(None) };
    let task = task_store_get(state, &id)
        .await?
        .ok_or_else(|| ApiError::BadRequest {
            code: "invalid_agent_task",
            message: "The Task does not exist.".into(),
        })?;
    Ok((task.run_by.provider() == provider).then_some(task.task_id))
}

#[cfg(test)]
mod tests {
    use crate::agent::driver::REVIEWED_PERMISSION_MODE;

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
                    task_id: None,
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
        assert!(
            codex[0]
                .model
                .reasoning
                .efforts()
                .contains(&"xhigh".to_string())
        );
        assert_eq!(codex[0].model.reasoning.default_effort(), Some("low"));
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
    async fn selected_efforts_use_the_same_models_and_validate_the_task_first() {
        let root = tempfile::tempdir().unwrap();
        let client = CodexThreadClient::mock(vec![MockCodexResponse::ok(
            "model/list",
            current_model_list_response(),
        )]);
        let state = task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client).await;

        let query = |task_id| {
            Query(AgentEffortsQuery {
                provider: Some("codex".into()),
                model: Some("gpt-5.6-sol".into()),
                task_id,
            })
        };

        let unknown = agent_efforts(State(state.clone()), query(Some("missing".into()))).await;
        assert!(matches!(
            unknown,
            Err(ApiError::BadRequest {
                code: "invalid_agent_task",
                ..
            })
        ));

        let Json(reasoning) = agent_efforts(State(state), query(None)).await.unwrap();
        assert_eq!(reasoning.default_effort(), Some("low"));
        assert!(reasoning.efforts().contains(&"xhigh".to_string()));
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
            task_id: None,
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
                task_id: None,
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

    #[tokio::test]
    async fn the_permission_route_identifies_an_unsupported_provider() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;

        let error = agent_permissions(
            State(state),
            Query(AgentPermissionsQuery {
                task_id: None,
                cwd: None,
                provider: Some("unknown".into()),
                model: None,
            }),
        )
        .await
        .unwrap_err();

        assert!(matches!(
            error,
            ApiError::BadRequest {
                code: "unsupported_provider",
                ..
            }
        ));
    }

    #[tokio::test]
    async fn missing_tasks_do_not_fall_back_to_general_agent_choices() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let model_error = agent_models(
            State(state.clone()),
            Query(AgentModelsQuery {
                provider: Some("codex".into()),
                task_id: Some("missing".into()),
            }),
        )
        .await
        .unwrap_err();
        let mode_error = agent_permissions(
            State(state),
            Query(AgentPermissionsQuery {
                provider: Some("codex".into()),
                task_id: Some("missing".into()),
                model: None,
                cwd: None,
            }),
        )
        .await
        .unwrap_err();

        for error in [model_error, mode_error] {
            assert!(matches!(
                error,
                ApiError::BadRequest {
                    code: "invalid_agent_task",
                    ..
                }
            ));
        }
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
                (Some("muse"), Some("Muse Code")),
                (Some("goose"), Some("Goose")),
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

    #[tokio::test]
    async fn a_failed_task_lookup_does_not_offer_an_unscoped_list() {
        let root = tempfile::tempdir().unwrap();
        let state = task_state_with_codex_client(
            RootedFs::new(root.path()).unwrap(),
            CodexThreadClient::mock(vec![]),
        )
        .await;
        let store = state.task_store.clone();
        let failed = std::thread::spawn(move || {
            store.read::<()>(|_| panic!("poison the in-memory store lock"))
        });
        assert!(failed.join().is_err());

        let task = task_for_agent(&state, TaskProvider::Codex, Some("task".into())).await;
        assert!(matches!(task, Err(ApiError::Internal(_))));
    }
}
