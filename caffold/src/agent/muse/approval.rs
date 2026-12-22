//! MSP distinguishes receipt, a decision on one requirement, and final resolution.

use super::{MuseClient, MuseEvent, Result, View, Watch, command_id, failed, field};
use crate::agent::approval::ApprovalResolveError;
use crate::agent::{
    ApprovalArgument, ApprovalDecision as Decision, ApprovalDetail, ApprovalOutcome,
    ApprovalRequest, ApprovalToolDetail, CAFFOLD_CLARIFICATION_FEEDBACK,
};
use serde_json::{Value, json};

pub(super) struct Pending {
    original: Value,
    pub request: ApprovalRequest,
    requirement: u64,
    choices: Vec<(Decision, String)>,
}

impl Pending {
    fn parse(task: &str, p: &Value) -> Result<Self> {
        let approval = field(p, "approvalId")?;
        let current = &p["currentRequirementId"];
        if field(current, "approvalId")? != approval {
            return Err(failed(
                "Muse approval stage does not belong to the request.",
            ));
        }

        let requirement = current["sourceIndex"]
            .as_u64()
            .ok_or_else(|| failed("Missing Muse approval stage."))?;
        let tool = field(p, "toolName")?;
        let subject = &p["subject"];

        let mut choices = Vec::new();
        for c in p["availableChoices"]
            .as_array()
            .ok_or_else(|| failed("Missing Muse choices."))?
        {
            let choice = match (field(c, "scope")?, field(c, "decision")?) {
                ("once", "approved") => Decision::Allow,
                ("session", "approvedForSession") => Decision::AllowForSession,
                ("once", "denied") => Decision::Deny,
                ("once", "abort") => Decision::DenyAndStop,
                // Never silently accept an amendment to a user's policy.
                _ => continue,
            };

            if !choices.iter().any(|(d, _)| *d == choice) {
                choices.push((choice, field(c, "choiceId")?.into()))
            }
        }

        let raw = p["rawArgs"].as_str().unwrap_or_default();
        let request = ApprovalRequest {
            id: format!("muse:{task}:{approval}:{requirement}"),
            turn_id: p["turnId"].as_str().map(String::from),
            item_id: p["itemId"].as_str().map(String::from),
            requires_human: p["protectedWrite"] != false
                || p["judgeEscalated"] != false
                || !matches!(
                    subject["kind"].as_str(),
                    Some("shell" | "tool" | "fileAccess" | "network")
                ),
            title: tool.into(),
            reason: p["reviewerReason"].as_str().map(String::from),
            detail: ApprovalDetail {
                command: subject["command"].as_str().map(String::from),
                cwd: subject["workspaceRoot"].as_str().map(String::from),
                tool: Some(ApprovalToolDetail {
                    server_name: tool.into(),
                    app_name: Some("Muse Code".into()),
                    description: None,
                    arguments: vec![
                        ApprovalArgument {
                            name: "subject".into(),
                            label: "Permission".into(),
                            value: subject.clone(),
                        },
                        ApprovalArgument {
                            name: "args".into(),
                            label: "Arguments".into(),
                            value: serde_json::from_str(raw)
                                .unwrap_or_else(|_| Value::String(raw.into())),
                        },
                    ],
                }),
                ..Default::default()
            },
            decisions: choices.iter().map(|(d, _)| *d).collect(),
        };

        Ok(Self {
            original: p.clone(),
            request,
            requirement,
            choices,
        })
    }
}

impl View {
    pub fn request(&mut self, client: &MuseClient, p: &Value) -> Result<()> {
        let id = field(p, "approvalId")?;
        let mut params = p.clone();
        if let Some(prev) = self.pending.get(id) {
            if p["currentRequirementId"]["sourceIndex"]
                .as_u64()
                .is_some_and(|index| index <= prev.requirement)
            {
                return Ok(());
            }
            params = prev.original.clone();

            for k in ["currentRequirementId", "availableChoices", "subject"] {
                params[k] = p[k].clone()
            }

            client.emit(MuseEvent::Resolved(
                self.task.clone(),
                prev.request.id.clone(),
                ApprovalOutcome::AnsweredElsewhere,
            ));
        }

        let next = Pending::parse(&self.task, &params)?;
        client.emit(MuseEvent::Approval(
            self.task.clone(),
            Box::new(next.request.clone()),
        ));

        self.pending.insert(id.into(), next);
        Ok(())
    }

    pub fn resolved(&mut self, client: &MuseClient, p: &Value) -> Result<()> {
        if let Some(pending) = self.pending.remove(field(p, "approvalId")?) {
            let outcome = if p["decision"] == "timedOut" {
                ApprovalOutcome::Expired
            } else {
                ApprovalOutcome::AnsweredElsewhere
            };
            client.emit(MuseEvent::Resolved(
                self.task.clone(),
                pending.request.id,
                outcome,
            ));
        }

        Ok(())
    }
}

impl MuseClient {
    pub(in crate::agent) async fn answer_approval(
        &self,
        task: &str,
        id: &str,
        decision: Decision,
    ) -> std::result::Result<(), ApprovalResolveError> {
        match self.resolve_approval(task, id, decision).await {
            Ok(true) => Ok(()),
            Ok(false) => Err(ApprovalResolveError::Withdrawn),
            Err(error) => Err(ApprovalResolveError::Unconfirmed(error)),
        }
    }

    pub(crate) async fn resolve_approval(
        &self,
        task: &str,
        id: &str,
        decision: Decision,
    ) -> Result<bool> {
        let binding = self.binding(task)?;
        let c = self.connection().await?;

        let command = command_id();
        let params = {
            let sessions = self.sessions();
            let Some(sub) = sessions
                .get(&binding.native_id)
                .filter(|s| s.generation == c.generation)
            else {
                return Ok(false);
            };

            let Watch::Live(view) = &sub.state else {
                return Err(failed("Muse is reconnecting."));
            };
            let Some((approval, pending)) = view.pending.iter().find(|(_, p)| p.request.id == id)
            else {
                return Ok(false);
            };

            let Some((_, choice)) = pending.choices.iter().find(|(d, _)| *d == decision) else {
                return Err(failed("Invalid Muse choice."));
            };
            json!({
                "sessionId": binding.native_id,
                "commandId": command,
                "approvalId": approval,
                "requirementId": {"approvalId": approval, "sourceIndex": pending.requirement},
                "choiceId": choice,
            })
        };

        let reply = c.call("approval/decide", params.clone()).await?;
        if reply["commandId"] != command
            || reply["approvalId"] != params["approvalId"]
            || reply["status"] != "accepted"
        {
            return Err(failed("Muse did not confirm the decision."));
        }

        Ok(true)
    }

    pub(super) fn clarify(&self, generation: u64, p: &Value) {
        let client = self.clone();
        let params = json!({
            "sessionId": p["sessionId"],
            "commandId": command_id(),
            "userInputId": p["userInputId"],
            "clarification": {"format": "text", "content": CAFFOLD_CLARIFICATION_FEEDBACK},
        });
        tokio::spawn(async move {
            if let Ok(c) = client.connection().await
                && c.generation == generation
            {
                let _ = c.call("userInput/clarify", params).await;
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_current_requirement_and_its_advertised_choices_can_be_answered() {
        let client = MuseClient::uninstalled();
        let mut events = client.subscribe();
        let mut view = View::new("task");

        let request = json!({"turnId": "turn", "approvalId": "request", "toolName": "bash", "itemId": "item",
        "subject": {"kind": "shell", "command": "pwd"}, "rawArgs": "{}",
        "protectedWrite": false, "judgeEscalated": false,
        "currentRequirementId": {"approvalId": "request", "sourceIndex": 0}, "availableChoices": [
            {"choiceId": "allow_once", "decision": "approved", "scope": "once"},
            {"choiceId": "amend", "decision": "approvedPolicyAmendment", "scope": "localPersistent"},
            {"choiceId": "stop", "decision": "abort", "scope": "once"}]});
        view.request(&client, &request).unwrap();

        let MuseEvent::Approval(task, card) = events.try_recv().unwrap() else {
            panic!("no card")
        };
        assert_eq!(task, "task");
        assert_eq!(card.id, "muse:task:request:0");
        assert_eq!(card.decisions, [Decision::Allow, Decision::DenyAndStop]);
        assert_eq!(card.detail.command.as_deref(), Some("pwd"));
        assert!(!card.requires_human);

        view.request(&client, &request).unwrap();

        assert!(events.try_recv().is_err());

        let update = json!({
            "approvalId": "request",
            "currentRequirementId": {"approvalId": "request", "sourceIndex": 1},
            "subject": {"kind": "future"},
            "availableChoices": [{"choiceId": "refuse", "decision": "denied", "scope": "once"}],
        });
        view.request(&client, &update).unwrap();

        assert!(matches!(
            events.try_recv().unwrap(),
            MuseEvent::Resolved(_, id, ApprovalOutcome::AnsweredElsewhere) if id == card.id
        ));
        let MuseEvent::Approval(_, next) = events.try_recv().unwrap() else {
            panic!("no next card")
        };

        assert_eq!(next.id, "muse:task:request:1");
        assert!(next.requires_human);
        assert_eq!(next.decisions, [Decision::Deny]);

        view.request(&client, &request).unwrap();
        assert!(events.try_recv().is_err());

        view.resolved(
            &client,
            &json!({"approvalId": "request", "decision": "timedOut"}),
        )
        .unwrap();

        assert!(matches!(
            events.try_recv().unwrap(),
            MuseEvent::Resolved(_,id,ApprovalOutcome::Expired) if id==next.id
        ));
        assert!(view.pending.is_empty());
    }
}
