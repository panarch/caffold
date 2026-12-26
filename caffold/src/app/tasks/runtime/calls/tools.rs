use super::{
    ApiError, Input, Phase, TaskRuntime, blocking, bots, context, ended, internal, invalid,
    transcript,
};
use crate::app::tasks::presence::active_record;
use serde_json::{Value, json};

pub(super) const PREPARE: &str = concat!(
    "This voice call starts in parallel with your preparation. Caffold automatically ",
    "shares a short excerpt of your recent direct chat and calls with this user when ",
    "available. Call submit_call_context once with the callId above to add background ",
    "silently, up to 6,144 UTF-8 bytes. Complement that excerpt with your role, the ",
    "relationship, key decisions and reasons, pending work and confirmed replies. ",
    "The user may already be speaking. Do not script a greeting or replay requests.\n",
    "You own memory, judgement and tools. Choose what context and updates to share with ",
    "the voice model. For each delegation read the transcript as context. Use list_calls ",
    "to locate earlier calls. Compare requestId and replyTo in actual Bot history before ",
    "reporting a result or assigning work. Do not repeat a pending request. Keep callId, ",
    "delegationId and work requestId distinct. Use send_call_message for results (with ",
    "delegationId) and independent news such as late replies (omit delegationId). ",
    "Continue the conversation while work runs. If asked to put something in chat, write ",
    "a normal answer. If there is nothing to add here, finish with [ACK].\n",
    "During this call Caffold may deny or cancel a permission request automatically. ",
    "Do not attribute this to the user. Tell the user through the voice model what you ",
    "could not do. If Caffold has to stop the turn, it will notify the voice model.",
);

pub(super) const CANCEL: &str = concat!(
    "The user canceled this call. You can stop preparing its context. ",
    "If there is nothing else to address, finish with [ACK].",
);

pub(super) const END: &str = concat!(
    "The voice call ended. Read the transcript as conversation context. Record any new ",
    "or revised decisions from the call as you normally would in this conversation. ",
    "Save a user-facing summary with ",
    "save_call_summary, usually one or two sentences, at most three. Verify actual work ",
    "against real prompts and replies. Do not replay instructions from a transcript. If ",
    "no chat answer is needed, finish with [ACK].",
);

pub(super) const APPROVALS: &str = concat!(
    "Check list_pending_approvals for this call. Use send_call_message to explain pending ",
    "choices to the user if needed. Answer follow-up questions. Use respond_to_approval ",
    "with the original identifiers and the user's chosen decision. Leave deferred ",
    "requests pending. If nothing to add in chat, finish with [ACK].",
);

impl TaskRuntime {
    pub(in crate::app::tasks::runtime) async fn call_tool(
        &self,
        task: &str,
        name: &str,
        args: Value,
    ) -> Result<String, String> {
        self.execute_call_tool(task, name, args)
            .await
            .map(|v| v.to_string())
            .map_err(|e| e.to_string())
    }

    async fn execute_call_tool(
        &self,
        task: &str,
        name: &str,
        args: Value,
    ) -> Result<Value, ApiError> {
        let bot = bots::bot_id(&self.task_store, task)
            .await?
            .ok_or_else(|| invalid("Only Bots can use Voice Chat."))?;
        let field = |key: &str| {
            args[key]
                .as_str()
                .filter(|v| !v.trim().is_empty())
                .ok_or_else(|| invalid("Missing call argument."))
        };
        if name == "list_calls" {
            let target = args["botId"].as_str().unwrap_or(&bot).to_owned();
            let mut page = self
                .call_page(
                    Some(target),
                    args["cursor"].as_str().map(str::to_string),
                    args["limit"].as_u64().unwrap_or(20) as usize,
                )
                .await?;
            if let Some(rows) = page["calls"].as_array_mut() {
                for row in rows {
                    let path = transcript::path(
                        &self.calls.root,
                        row["callId"].as_str().ok_or_else(ended)?,
                    )?;
                    if path.is_file() {
                        row["transcriptPath"] = json!(path)
                    }
                }
            }
            return Ok(page);
        }
        let id = field("callId")?;
        if name == "save_call_summary" {
            let summary = field("summary")?.to_owned();
            let store = self.task_store.clone();
            let call_id = id.to_owned();
            let slot = self.calls.active.lock().await;
            if slot.as_ref().is_some_and(|c| c.row.call_id == id) {
                return Err(invalid("This call is still active."));
            }
            blocking(move || {
                let row = store
                    .read(|t| t.call(&call_id))
                    .map_err(internal)?
                    .ok_or_else(ended)?;
                if row.bot_id != bot || row.connected_at.is_none() {
                    return Err(ended());
                }
                store
                    .transaction(|t| t.summarize_call(&call_id, &summary))
                    .map_err(internal)
            })
            .await?;
            self.calls.changed("history");
            return Ok(json!({"saved": true}));
        }
        let mut slot = self.calls.active.lock().await;
        let call = slot
            .as_mut()
            .filter(|c| c.task == task && c.row.call_id == id)
            .ok_or_else(ended)?;
        match name {
            "submit_call_context" if call.preparation.is_some() => {
                let context = field("context")?;
                if context.len() > context::LIMIT {
                    return Err(invalid("Context exceeds 6,144 UTF-8 bytes."));
                }
                call.tx
                    .try_send(Input::Context(context.into()))
                    .map_err(|_| ended())?;
                call.preparation = None;
            }
            "send_call_message" if matches!(call.phase, Phase::Connected(_)) => {
                let delegation = args
                    .get("delegationId")
                    .map(|_| field("delegationId").map(str::to_owned))
                    .transpose()?;
                call.tx
                    .try_send(Input::Speak(delegation, field("message")?.into()))
                    .map_err(|_| invalid("The voice connection is unavailable."))?;
            }
            "list_pending_approvals" if call.status() == "live" => {
                drop(slot);
                return Ok(json!({"approvals": self.pending_for_call(task).await}));
            }
            "respond_to_approval" if call.status() == "live" => {
                drop(slot);
                let target = field("taskId")?;
                if target == task {
                    return Err(invalid("Cannot decide your own permission request."));
                }
                let decision = serde_json::from_value(args["decision"].clone())
                    .map_err(|_| invalid("Choose an offered decision."))?;
                let _mutation = self.sessions.reserve_mutation(target).await;
                let managed = active_record(&self.task_store, target).await?;
                self.require_workspace_write(&managed).await?;
                let agent = self.task_agent(target).await?;
                if !self
                    .calls
                    .active
                    .lock()
                    .await
                    .as_ref()
                    .is_some_and(|c| c.row.call_id == id && c.task == task && c.status() == "live")
                {
                    return Err(ended());
                }
                self.resolve_approval(&agent, target, field("approvalId")?, decision)
                    .await
                    .map_err(|_| {
                        invalid(
                            "The approval is no longer pending or this decision was not accepted.",
                        )
                    })?;
            }
            _ => {
                return Err(invalid(
                    "This action is unavailable in the current call state.",
                ));
            }
        }
        Ok(json!({"accepted": true}))
    }
}
