//! Contract for the MSP surface used by the driver. Extensions are allowed.

use serde_json::Value;
use std::{fs, process::Command};

fn schema(experimental: bool) -> Value {
    let dir = tempfile::tempdir().unwrap();
    let mut export = Command::new("muse");
    export
        .env("MUSE_NO_AUTO_UPDATE", "1")
        .args(["schema", "generate-json-schema", "--out"])
        .arg(dir.path());
    if experimental {
        export.arg("--experimental");
    }

    assert!(export.status().unwrap().success());
    serde_json::from_slice(&fs::read(dir.path().join("msp.schema.json")).unwrap()).unwrap()
}

fn required(def: &Value, name: &str, kind: &str) {
    assert!(
        def["required"]
            .as_array()
            .unwrap()
            .contains(&Value::from(name)),
        "expected required {name}"
    );

    assert_eq!(def["properties"][name]["type"], kind, "type of {name}");
}

#[test]
#[ignore = "requires Muse Code 1.4.28 or later, offline"]
fn stable_session_turn_and_approval_contract() {
    let wire = schema(false);
    let d = &wire["$defs"];
    let methods = &wire["methods"];

    assert_eq!(
        methods["initialize"]["result"]["$ref"],
        "#/$defs/InitializeResult"
    );
    required(&d["InitializeResult"], "museHome", "string");

    assert_eq!(
        methods["session/start"]["result"]["$ref"],
        "#/$defs/SessionStartResult"
    );
    required(&d["Session"], "sessionId", "string");
    required(&d["Session"], "path", "string");

    assert_eq!(
        methods["session/read"]["result"]["$ref"],
        "#/$defs/SessionReadResult"
    );
    required(&d["SessionReadResult"], "viewCursor", "string");

    assert_eq!(
        methods["session/resume"]["result"]["$ref"],
        "#/$defs/SessionResumeResult"
    );
    assert_eq!(
        methods["session/fork"]["result"]["$ref"],
        "#/$defs/SessionForkResult"
    );
    required(&d["SessionForkParams"], "sessionId", "string");
    required(&d["SessionForkParams"], "commandId", "string");
    required(&d["ForkProvenance"], "sessionId", "string");
    required(&d["ForkProvenance"], "commandId", "string");

    assert_eq!(
        methods["session/leave"]["result"]["$ref"],
        "#/$defs/SessionLeaveResult"
    );
    required(&d["SessionLeaveResult"], "commandId", "string");
    required(&d["SessionLeaveCompletedParams"], "sessionId", "string");
    required(&d["SessionLeaveCompletedParams"], "commandId", "string");

    assert_eq!(
        d["SessionLeaveCompletedParams"]["properties"]["outcome"]["$ref"],
        "#/$defs/SessionLeaveOutcome"
    );

    assert_eq!(
        methods["turn/start"]["result"]["$ref"],
        "#/$defs/TurnStartResult"
    );
    required(&d["TurnStartResult"], "commandId", "string");
    required(&d["TurnStartResult"], "turnId", "string");

    let dispositions = d["TurnStartDisposition"]["enum"].as_array().unwrap();
    assert!(dispositions.contains(&Value::from("started")));
    assert!(dispositions.contains(&Value::from("queued")));

    required(&d["TurnSteerParams"], "expectedTurnId", "string");
    required(&d["TurnUnqueueParams"], "turnId", "string");

    assert_eq!(
        methods["turn/interrupt"]["result"]["$ref"],
        "#/$defs/TurnInterruptResult"
    );

    let notifications = &wire["notifications"];

    assert_eq!(
        notifications["item/delta"]["params"]["$ref"],
        "#/$defs/ItemDeltaParams"
    );
    required(&d["ItemDeltaParams"], "delta", "string");
    required(&d["Item"], "revision", "integer");

    assert_eq!(
        notifications["session/contextUsage"]["params"]["$ref"],
        "#/$defs/SessionContextUsageParams"
    );
    required(&d["SessionContextUsageParams"], "usedTokens", "integer");

    assert_eq!(
        d["SessionContextUsageParams"]["properties"]["windowTokens"]["type"],
        "integer"
    );

    assert_eq!(
        methods["task/list"]["result"]["$ref"],
        "#/$defs/TaskListResult"
    );
    required(&d["TaskListResult"], "tasks", "array");

    assert_eq!(
        methods["item/readOutput"]["result"]["$ref"],
        "#/$defs/ItemReadOutputResult"
    );
    required(&d["ItemReadOutputParams"], "outputRef", "string");
    required(&d["ItemReadOutputResult"], "byteLen", "integer");
    required(&d["ItemReadOutputResult"], "offsetBytes", "integer");
    required(&d["ItemReadOutputResult"], "eof", "boolean");

    assert_eq!(
        notifications["view/gap"]["params"]["$ref"],
        "#/$defs/ViewGapParams"
    );
    assert_eq!(
        notifications["turn/completed"]["params"]["$ref"],
        "#/$defs/TurnCompletedParams"
    );

    assert_eq!(
        wire["requests"]["approval/request"]["result"]["$ref"],
        "#/$defs/RequestReceipt"
    );
    assert_eq!(
        wire["requests"]["userInput/request"]["result"]["$ref"],
        "#/$defs/RequestReceipt"
    );

    required(&d["ApprovalRequirementRef"], "approvalId", "string");
    required(&d["ApprovalRequirementRef"], "sourceIndex", "integer");

    assert_eq!(
        d["ApprovalDecideParams"]["properties"]["requirementId"]["$ref"],
        "#/$defs/ApprovalRequirementRef"
    );
    required(&d["ApprovalDecideParams"], "choiceId", "string");
    required(&d["ApprovalListPendingResult"], "approvals", "array");

    let errors = wire["errors"].as_array().unwrap();

    assert!(
        errors
            .iter()
            .any(|e| e["code"] == -32020 && e["kind"] == "sessionNotFound")
    );

    assert!(
        errors
            .iter()
            .any(|e| e["code"] == -32030 && e["kind"] == "commandRejected")
    );
}

#[test]
#[ignore = "requires Muse Code 1.4.28 or later, offline"]
fn experimental_host_limits_workspace_and_session_tools() {
    let wire = schema(true);
    let d = &wire["$defs"];

    assert!(wire["methods"]["host/readLimits"].is_object());
    assert_eq!(
        wire["methods"]["model/list"]["result"]["$ref"],
        "#/$defs/ModelListResult"
    );
    required(&d["ModelListResult"], "models", "array");
    required(&d["ModelListResult"], "providerId", "string");

    assert_eq!(
        d["ModelCatalogEntry"]["properties"]["variants"]["$ref"],
        "#/$defs/ModelReasoningEffortVariants"
    );
    assert_eq!(
        d["ModelCatalogEntry"]["properties"]["defaultReasoningEffort"]["$ref"],
        "#/$defs/ReasoningEffort"
    );

    assert_eq!(
        d["TurnStartParams"]["properties"]["reasoningEffort"]["$ref"],
        "#/$defs/ReasoningEffort"
    );

    assert_eq!(
        wire["methods"]["settings/read"]["result"]["$ref"],
        "#/$defs/SettingsReadResult"
    );
    required(&d["SettingsReadResult"], "values", "object");

    assert_eq!(
        wire["methods"]["session/setModel"]["result"]["$ref"],
        "#/$defs/SessionSetModelResult"
    );
    required(&d["SessionSetModelResult"], "commandId", "string");
    assert_eq!(
        wire["methods"]["session/setReasoningEffort"]["result"]["$ref"],
        "#/$defs/SessionSetReasoningEffortResult"
    );
    required(&d["SessionSetReasoningEffortResult"], "commandId", "string");
    for name in [
        "SessionSetReasoningEffortParams",
        "SessionReasoningEffortChangedParams",
    ] {
        required(&d[name], "sessionId", "string");
        assert_eq!(
            d[name]["properties"]["reasoningEffort"]["$ref"],
            "#/$defs/ReasoningEffort"
        );
    }

    assert_eq!(
        d["SessionStartParams"]["properties"]["limits"]["$ref"],
        "#/$defs/SessionLimitsChoice"
    );
    assert_eq!(
        d["SessionLimitsChoice"]["properties"]["workspaceTrusted"]["type"],
        "boolean"
    );

    assert_eq!(
        d["SessionResumeParams"]["properties"]["workspaceRoots"]["items"]["type"],
        "string"
    );
    assert_eq!(
        d["SessionResumeParams"]["properties"]["permissionProfile"]["type"],
        "string"
    );

    assert_eq!(
        d["SessionForkParams"]["properties"]["config"]["$ref"],
        "#/$defs/SessionConfig"
    );
    assert_eq!(
        d["SessionConfig"]["properties"]["mcpServers"]["additionalProperties"]["$ref"],
        "#/$defs/SessionMcpServerConfig"
    );

    assert!(wire["methods"]["permissionProfile/list"].is_object());
    assert!(wire["methods"]["mcpServer/readInventory"].is_object());
    required(&d["McpServerReadInventoryParams"], "sessionId", "string");
    assert_eq!(
        d["McpServerReadInventoryParams"]["properties"]["includeTools"]["type"],
        "boolean"
    );
    required(&d["McpRuntimeInventoryRow"], "name", "string");
    required(&d["McpRuntimeInventoryRow"], "state", "string");

    assert_eq!(
        d["McpRuntimeInventoryRow"]["properties"]["tools"]["items"]["type"],
        "string"
    );
}
