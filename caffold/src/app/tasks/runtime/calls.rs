//! The server owns one outgoing call. The initiating browser owns the microphone
//! and playback, and the Bot's original conversation owns every work request.
mod context;
mod driver;
mod history;
mod media;
mod settings;
mod tools;
mod transcript;
pub(in crate::app::tasks) use driver::{Choice, Provider};

use super::TaskRuntime;
use crate::{
    agent::ThreadStatus,
    app::{
        error::ApiError,
        tasks::{bots, now_ms, sent_by_agent::SentByAgent, sessions::PromptTarget},
    },
    task_store::BotCall,
};
use serde_json::{Value, json};
use std::{fmt::Display, path::PathBuf, sync::Arc};
use tokio::{
    sync::{Mutex, broadcast, mpsc, watch},
    task::spawn_blocking,
};
use transcript::Transcript;
use uuid::Uuid;

#[derive(Clone)]
pub(in crate::app::tasks) struct Calls {
    root: PathBuf,
    #[cfg(test)]
    mock_endpoint: Option<String>,
    active: Arc<Mutex<Option<Active>>>,
    updates: broadcast::Sender<Value>,
    settings_write: Arc<Mutex<()>>,
}

impl Default for Calls {
    fn default() -> Self {
        Self::new(PathBuf::new())
    }
}

/// Accept -> Preparing -> Connecting -> Connected -> end. Cancel or failure
/// may end any phase. Pause and mute survive loss of either transport.
enum Phase {
    Preparing,
    Connecting,
    Connected(Transcript),
}

struct Active {
    row: BotCall,
    task: String,
    name: String,
    phase: Phase,
    // The Bot can supply background once, independently of the media handshake.
    preparation: Option<watch::Receiver<Option<String>>>,
    received_reply: bool,
    owner: Uuid,
    browser: Option<Uuid>,
    muted: bool,
    paused: bool,
    reconnecting: bool,
    provider_lost: bool,
    tx: mpsc::Sender<Input>,
    audio: broadcast::Sender<Vec<u8>>,
    stop: watch::Sender<bool>,
}

enum Input {
    Context(String),
    Audio(Vec<u8>),
    Speak(Option<String>, String),
}

impl Active {
    fn status(&self) -> &'static str {
        match self.phase {
            Phase::Preparing | Phase::Connecting => "connecting",
            Phase::Connected(_) if self.reconnecting || self.provider_lost => "reconnecting",
            Phase::Connected(_) if self.paused => "paused",
            Phase::Connected(_) => "live",
        }
    }

    fn view(&self) -> Value {
        let status = self.status();
        let progress = match self.phase {
            Phase::Preparing => Some("preparing"),
            Phase::Connecting => Some("connecting"),
            Phase::Connected(_) if status == "live" && !self.received_reply => Some("waiting"),
            Phase::Connected(_) => None,
        };

        json!({
            "callId": self.row.call_id,
            "botId": self.row.bot_id,
            "connectedAt": self.row.connected_at,
            "status": status,
            "progress": progress,
            "muted": self.muted,
            "paused": self.paused,
        })
    }

    fn prompt(&self, kind: &str, body: &str) -> String {
        SentByAgent::VoiceCall {
            call_id: self.row.call_id.clone(),
            kind: kind.into(),
        }
        .prompt(body)
    }
}

fn invalid(message: &str) -> ApiError {
    ApiError::BadRequest {
        code: "invalid_call",
        message: message.into(),
    }
}

fn busy() -> ApiError {
    ApiError::Conflict {
        code: "call_busy",
        message: "A call is in progress or the Bot is busy.".into(),
    }
}

fn ended() -> ApiError {
    ApiError::NotFound {
        code: "call_not_found",
        message: "The call has ended or is unavailable.".into(),
    }
}

fn internal(e: impl Display) -> ApiError {
    ApiError::Internal(e.to_string())
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    spawn_blocking(f).await.map_err(internal)?
}

impl Calls {
    pub(in crate::app::tasks) fn new(root: PathBuf) -> Self {
        Self {
            root,
            #[cfg(test)]
            mock_endpoint: None,
            active: Arc::default(),
            updates: broadcast::channel(256).0,
            settings_write: Arc::default(),
        }
    }

    fn changed(&self, kind: &str) {
        let _ = self.updates.send(json!({"type": kind}));
    }

    fn publish(&self, active: Option<&Active>) {
        let _ = self
            .updates
            .send(json!({"type": "state", "active": active.map(Active::view)}));
    }

    pub(super) async fn call_id_for(&self, task: &str) -> Option<String> {
        self.active
            .lock()
            .await
            .as_ref()
            .filter(|c| c.task == task)
            .map(|c| c.row.call_id.clone())
    }

    pub(super) async fn notify_turn_stopped(&self, id: &str) {
        // A stopped turn cannot tell the caller what happened.
        let slot = self.active.lock().await;
        if let Some(call) = slot.as_ref().filter(|c| c.row.call_id == id) {
            let message = "The Bot's current task stopped because it needed additional permission. \
                           Tell the user briefly. Do not retry.";
            let _ = call.tx.try_send(Input::Speak(None, message.into()));
        }
    }

    pub(in crate::app::tasks) async fn in_call(&self, task: &str) -> bool {
        self.call_id_for(task).await.is_some()
    }

    pub(in crate::app::tasks) async fn guard_removal(&self, task: &str) -> Result<(), ApiError> {
        if self.in_call(task).await {
            Err(busy())
        } else {
            Ok(())
        }
    }
}

impl TaskRuntime {
    pub(in crate::app::tasks) async fn start_call(
        &self,
        bot: String,
        choice: Choice,
    ) -> Result<Value, ApiError> {
        choice.validate()?;
        let key = self.calls.key(choice.provider).await?;
        let task = bots::task_id(&self.task_store, &bot).await?;
        if self.calls.active.lock().await.is_some() {
            return Err(busy());
        }

        let recipient = self.reserve_prompt(&task).await?;
        let agent = self.prepare_prompt_agent(&recipient.managed).await?;
        let (target, snapshot) = self.prompt_target(&agent, &recipient).await?;
        if !matches!(target, PromptTarget::Start { .. })
            || !snapshot
                .and_then(|s| s.conversation)
                .is_some_and(|c| matches!(c.status, ThreadStatus::Idle))
        {
            return Err(busy());
        }

        let mut slot = self.calls.active.lock().await;
        if slot.is_some() {
            return Err(busy());
        }

        let id = Uuid::now_v7().to_string();
        let owner = Uuid::new_v4();
        let now = now_ms();
        let row = BotCall {
            call_id: id.clone(),
            bot_id: bot,
            created_at: now as i64,
            connected_at: None,
            ended_at: None,
            summary: None,
            reason: None,
            result: None,
            voice_provider: choice.provider.name().into(),
            voice_model: choice.model.clone(),
            voice_name: choice.voice.clone(),
        };
        let store = self.task_store.clone();
        let row = blocking(move || {
            store
                .transaction(|t| t.insert_call(&row))
                .map_err(internal)?;
            Ok(row)
        })
        .await?;

        let (tx, rx) = mpsc::channel(80);
        let (stop, stopped) = watch::channel(false);
        let (receipt, turn) = watch::channel(None);
        let call = Active {
            row,
            task,
            name: recipient.managed.display_name.clone(),
            owner,
            browser: None,
            phase: Phase::Preparing,
            preparation: Some(turn),
            received_reply: false,
            tx,
            stop,
            audio: broadcast::channel(64).0,
            muted: false,
            paused: false,
            reconnecting: false,
            provider_lost: false,
        };

        let prompt = call.prompt("prepare", tools::PREPARE);
        let response = json!({"active": call.view(), "owner": owner});
        *slot = Some(call);
        self.calls.publish(slot.as_ref());
        self.calls.changed("history");
        drop(slot);

        let runtime = self.clone();
        tokio::spawn(async move {
            match runtime
                .submit_reserved_agent_prompt(recipient, &prompt, &Default::default(), true, now)
                .await
            {
                Ok(sent) => {
                    receipt.send_replace(Some(sent.turn_id));
                }

                Err(_) => {
                    tracing::warn!("The Bot could not supplement the voice call");
                }
            }
        });

        self.run_media(id.clone(), choice, key, agent.driver(), rx, stopped);
        self.await_browser(id);
        Ok(response)
    }

    pub(in crate::app::tasks) async fn finish_call(
        &self,
        id: &str,
        reason: Option<&str>,
    ) -> Result<(), ApiError> {
        let mut slot = self.calls.active.lock().await;
        self.finish_locked(&mut slot, id, reason).await
    }

    async fn finish_locked(
        &self,
        slot: &mut Option<Active>,
        id: &str,
        reason: Option<&str>,
    ) -> Result<(), ApiError> {
        if slot.as_ref().is_none_or(|c| c.row.call_id != id) {
            return Err(ended());
        }

        let c = slot.take().expect("matched active call");
        c.stop.send_replace(true);
        let connected = c.row.connected_at.is_some();
        let result = if reason.is_some() {
            "failed"
        } else if connected {
            "completed"
        } else {
            "canceled"
        };

        let store = self.task_store.clone();
        let call_id = id.to_string();
        let at = now_ms() as i64;
        let reason = reason.map(str::to_owned);
        let saved = blocking(move || {
            store
                .transaction(|t| t.finish_call(&call_id, at, result, reason.as_deref()))
                .map_err(internal)
        })
        .await;

        let _ = self.calls.updates.send(json!({
            "type": "state",
            "active": null,
            "ended": id,
            "result": result,
        }));
        self.calls.changed("history");

        if connected {
            let path = transcript::path(&self.calls.root, id)?;
            self.call_prompt(
                &c,
                "end",
                &format!("Transcript: {}\n{}", path.display(), tools::END),
            );
        } else if result == "canceled"
            && let Some(rx) = &c.preparation
        {
            let rx = rx.clone();
            let text = c.prompt("cancel", tools::CANCEL);
            let runtime = self.clone();
            tokio::spawn(async move {
                if let Some(turn) = preparation_turn(rx).await
                    && runtime
                        .steer_agent_prompt(&c.task, turn, &text)
                        .await
                        .is_err()
                {
                    tracing::warn!("Could not notify the Bot of a canceled call");
                }
            });
        }
        saved
    }

    fn call_prompt(&self, c: &Active, kind: &str, body: &str) {
        let task = c.task.clone();
        let text = c.prompt(kind, body);
        let runtime = self.clone();
        tokio::spawn(async move {
            if runtime
                .submit_agent_prompt(&task, &text, &Default::default(), true)
                .await
                .is_err()
            {
                tracing::warn!("Voice call input could not be delivered to its Bot");
            }
        });
    }

    pub(super) async fn check_call_approvals(&self) {
        if let Some(c) = self
            .calls
            .active
            .lock()
            .await
            .as_ref()
            .filter(|c| c.status() == "live")
        {
            self.call_prompt(c, "approvals", tools::APPROVALS)
        }
    }
}

// Cancellation can precede the preparation receipt.
async fn preparation_turn(mut receipt: watch::Receiver<Option<String>>) -> Option<String> {
    receipt.wait_for(Option::is_some).await.ok()?.clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        agent::codex::{CodexThreadClient, MockCodexResponse, decode_server_request},
        app::tasks::{
            TaskState, routes,
            sent_by_agent::SentPrompt,
            test_support::{resumed_task, task_state_with_codex_client},
        },
        fs::RootedFs,
        task_store::{ManagedTask, RunBy},
    };
    use futures_util::StreamExt;
    use tokio::time::{Duration, timeout};

    pub(super) fn example_call() -> BotCall {
        BotCall {
            call_id: Uuid::now_v7().to_string(),
            bot_id: "bot".into(),
            voice_provider: "openai".into(),
            voice_model: "gpt-live-1.2".into(),
            voice_name: "noeul".into(),
            created_at: 10,
            connected_at: Some(20),
            ended_at: None,
            result: None,
            reason: None,
            summary: None,
        }
    }

    #[tokio::test]
    async fn a_day_removes_only_confirmed_records_across_pages_and_restores_staged_files_on_error()
    {
        let (_dir, state, _, _) = call_fixture().await;
        let runtime = &state.task_runtime;
        let mut rows: Vec<_> = (0..53)
            .map(|i| {
                let mut row = example_call();
                row.bot_id = format!("bot-{}", i % 2);
                row.created_at = i;
                row.summary = Some("summary".into());
                row
            })
            .collect();
        let outside = rows.pop().unwrap();
        let store = &state.task_store;
        store
            .transaction(|t| {
                for row in rows.iter().chain([&outside]) {
                    t.insert_call(row)?;
                }
                Ok(())
            })
            .unwrap();
        let ids = runtime.finished_calls(1, 52).await.unwrap();
        assert_eq!(ids.len(), 51);
        assert!(!ids.contains(&outside.call_id));
        assert!(!ids.contains(&rows[0].call_id));
        let file = transcript::path(&runtime.calls.root, &ids[0]).unwrap();
        std::fs::create_dir_all(&runtime.calls.root).unwrap();
        std::fs::write(&file, "entry").unwrap();
        let mut invalid = ids.clone();
        invalid.push(outside.call_id.clone());
        assert!(runtime.delete_calls(invalid, Some(1..52)).await.is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "entry");
        assert_eq!(runtime.finished_calls(1, 52).await.unwrap().len(), 51);
        let later = example_call();
        store.transaction(|t| t.insert_call(&later)).unwrap();
        runtime.delete_calls(ids, Some(1..52)).await.unwrap();
        assert!(!file.exists());
        assert_eq!(
            runtime.finished_calls(1, 52).await.unwrap(),
            vec![later.call_id]
        );
        assert_eq!(runtime.finished_calls(0, 53).await.unwrap().len(), 3);
    }

    #[tokio::test]
    async fn http_mcp_only_exposes_other_call_history_to_bots_and_limits_summary_edits_to_the_owner()
     {
        let (_dir, state, _client, bot) = call_fixture().await;
        let runtime = &state.task_runtime;

        let mut other = example_call();
        other.bot_id = "second".into();
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&ManagedTask::new(
                    "bot-task-2",
                    RunBy::Codex,
                    None,
                    None,
                    None,
                ))?;
                t.insert_bot("second", "bot-task-2")?;
                t.insert_call(&other)
            })
            .unwrap();

        let args = json!({"botId": "second", "limit": 1});
        assert!(
            runtime
                .execute_http_mcp_tool(None, "regular", "list_calls", args.clone())
                .await
                .is_err()
        );
        let page = runtime
            .execute_http_mcp_tool(None, "pm", "list_calls", args)
            .await
            .unwrap();
        let row = &serde_json::from_str::<Value>(&page).unwrap()["calls"][0];
        assert_ne!(row["botId"], bot);
        assert_eq!(row["callId"], other.call_id);

        let args = json!({"callId": other.call_id, "summary": "not mine"});
        assert!(
            runtime
                .execute_http_mcp_tool(None, "pm", "save_call_summary", args)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn opening_excerpt_interleaves_retained_speech_with_only_this_bots_direct_chat() {
        let (_dir, state, client, id) =
            start_call_with_history(Provider::Google, None, "before").await;
        let runtime = &state.task_runtime;

        let excerpt = context::recent(runtime, &id, &client.driver()).await;
        assert_eq!(
            context::labeled(&excerpt),
            "[Chat / User] before
[Chat / Bot] answer
[Call / User] spoken
[Call / Bot] same
[Chat / User] after"
        );
        runtime.finish_call(&id, None).await.unwrap();
    }

    pub(super) async fn start_call_with_history(
        provider: Provider,
        endpoint: Option<String>,
        message: &str,
    ) -> (tempfile::TempDir, TaskState, CodexThreadClient, String) {
        use transcript::{Fragment, Speaker};

        let history = json!({"data":[
            {"id":"next","status":"completed","startedAt":3,"items":[
                {"id":"u","type":"userMessage","content":[{"type":"text","text":"after"}]},
                {"id":"ack","type":"agentMessage","text":"[ACK]"}
            ]},
            {"id":"first","status":"completed","startedAt":1,"items":[
                {"id":"u","type":"userMessage","content":[{"type":"text","text":message}]},
                {"id":"p","type":"agentMessage","text":"private","phase":"commentary"},
                {"id":"a","type":"agentMessage","text":"answer"}
            ]}
        ],"nextCursor":null});
        let (dir, mut state, client, bot) = call_fixture_with(vec![
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn":{"id":"prepare","status":"inProgress","items":[]}}),
            ),
            MockCodexResponse::ok("thread/turns/list", history),
        ])
        .await;
        let runtime = &mut state.task_runtime;

        for (owner, words) in [(bot.clone(), "same"), ("second".to_owned(), "private")] {
            let mut old = example_call();
            old.bot_id = owner.clone();
            old.connected_at = Some(2000);
            state
                .task_store
                .transaction(|t| {
                    if owner != bot {
                        t.insert_managed_task(&ManagedTask::new(
                            "other",
                            RunBy::Codex,
                            None,
                            None,
                            None,
                        ))?;
                        t.insert_bot(&owner, "other")?;
                    }
                    t.insert_call(&old)
                })
                .unwrap();
            let mut transcript =
                Transcript::create(&runtime.calls.root, &old, "Planning", 2000).unwrap();
            for (speaker, text) in [(Speaker::User, "spoken"), (Speaker::Bot, words)] {
                let driver::Event::Speech(part) = Fragment::delta(speaker, &json!(text), None)
                else {
                    unreachable!()
                };
                transcript.update(part).unwrap();
            }
        }

        runtime.calls.mock_endpoint = endpoint;
        runtime
            .calls
            .configure(None, Some(provider), Some("test".into()))
            .await
            .unwrap();
        let dial = runtime
            .start_call(
                bot,
                Choice {
                    provider,
                    model: provider.model().into(),
                    voice: provider.default_voice().into(),
                },
            )
            .await
            .unwrap();
        let id = dial["active"]["callId"].as_str().unwrap().to_owned();
        (dir, state, client, id)
    }

    #[tokio::test]
    async fn cancel_before_the_receipt_notifies_only_the_original_preparation_turn() {
        let (start, release) = MockCodexResponse::gated_ok(
            "turn/start",
            json!({"turn":{"id":"prepare","status":"inProgress","items":[]}}),
        );
        let (_root, state, client, bot) = call_fixture_with(vec![
            start,
            MockCodexResponse::ok("turn/steer", json!({"turnId":"prepare"})),
        ])
        .await;
        let runtime = &state.task_runtime;
        let mut events = runtime.events.subscribe();
        let provider = Provider::Openai;
        runtime
            .calls
            .configure(None, Some(provider), Some("placeholder".into()))
            .await
            .unwrap();
        let choice = Choice {
            provider,
            model: provider.model().into(),
            voice: "noeul".into(),
        };

        let receipt = runtime
            .start_call(bot.clone(), choice.clone())
            .await
            .unwrap();
        let id = receipt["active"]["callId"].as_str().unwrap();
        assert_eq!(receipt["active"]["status"], "connecting");
        assert!(runtime.start_call(bot.clone(), choice).await.is_err());

        let prompt = timeout(Duration::from_secs(3), async {
            loop {
                if let Some((_, p)) = client
                    .mock_requests()
                    .await
                    .into_iter()
                    .find(|(m, _)| m == "turn/start")
                {
                    break p;
                }
                tokio::task::yield_now().await
            }
        })
        .await
        .unwrap();

        let text = prompt["input"][0]["text"].as_str().unwrap();
        let received = SentPrompt::read(text).unwrap();
        assert_eq!(json!(received.sender)["callId"], id);
        assert!(received.body.contains("6,144"));
        assert!(
            runtime
                .call_tool("regular", "list_calls", json!({}))
                .await
                .is_err()
        );
        assert!(
            runtime
                .call_tool(
                    "pm",
                    "send_call_message",
                    json!({"callId": id, "message": "hello"})
                )
                .await
                .is_err()
        );
        assert!(
            runtime
                .call_tool(
                    "pm",
                    "submit_call_context",
                    json!({"callId": id, "context": "가".repeat(2049)})
                )
                .await
                .is_err()
        );

        timeout(Duration::from_secs(3), runtime.finish_call(id, None))
            .await
            .unwrap()
            .unwrap();
        assert!(runtime.finish_call(id, None).await.is_err());
        assert!(!runtime.calls.in_call("pm").await);
        release.send(()).unwrap();
        let cancel = timeout(Duration::from_secs(3), async {
            loop {
                if let Some(payload) = events.recv().await.unwrap().event.payload
                    && payload["sentByAgent"]["kind"] == "cancel"
                {
                    break payload;
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(cancel["turnId"], "prepare");
        assert_eq!(cancel["sentByAgent"]["callId"], id);
        assert_eq!(cancel["text"], tools::CANCEL);
        let requests = client.mock_requests().await;
        assert_eq!(
            requests.iter().map(|(m, _)| m.as_str()).collect::<Vec<_>>(),
            ["thread/resume", "turn/start", "turn/steer"]
        );
        assert_eq!(requests[2].1["threadId"], "pm");
        assert_eq!(requests[2].1["expectedTurnId"], "prepare");
        assert!(runtime.completion_push_mutes.take("pm", "prepare"));

        assert!(
            runtime
                .call_tool(
                    "pm",
                    "submit_call_context",
                    json!({"callId": id, "context": "late"})
                )
                .await
                .is_err()
        );
        assert!(runtime.last_voice(bot.clone()).await.unwrap()["voice"].is_null());

        let row = runtime.call_detail(id.into()).await.unwrap();
        assert_eq!(row["call"]["result"], "canceled");
        assert!(row["call"]["connectedAt"].is_null());
        assert_eq!(row["lines"], json!([]));
        runtime.delete_call(id.into()).await.unwrap();
        assert!(runtime.call_detail(id.into()).await.is_err());
    }

    #[tokio::test]
    async fn cancel_during_the_voice_handshake_has_no_preparation_turn_to_notify() {
        use tokio::net::TcpListener;

        let (_root, mut state, client, bot) = call_fixture().await;
        let runtime = &mut state.task_runtime;
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        runtime.calls.mock_endpoint = Some(format!("ws://{}", server.local_addr().unwrap()));
        let provider = Provider::Openai;
        runtime
            .calls
            .configure(None, Some(provider), Some("placeholder".into()))
            .await
            .unwrap();
        let dial = runtime
            .start_call(
                bot,
                Choice {
                    provider,
                    model: provider.model().into(),
                    voice: "noeul".into(),
                },
            )
            .await
            .unwrap();
        let id = dial["active"]["callId"].as_str().unwrap();
        let turn = {
            let slot = runtime.calls.active.lock().await;
            slot.as_ref().unwrap().preparation.clone().unwrap()
        };
        assert_eq!(preparation_turn(turn).await.as_deref(), Some("prepare"));

        runtime
            .call_tool(
                "pm",
                "submit_call_context",
                json!({"callId": id, "context": "hello"}),
            )
            .await
            .unwrap();
        let _connecting = timeout(Duration::from_secs(3), server.accept())
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(
            runtime.calls.active.lock().await.as_ref().unwrap().phase,
            Phase::Connecting
        ));
        runtime.finish_call(id, None).await.unwrap();

        let detail = runtime.call_detail(id.into()).await.unwrap();
        assert_eq!(detail["call"]["result"], "canceled");
        assert!(detail["call"]["connectedAt"].is_null());
        assert_eq!(
            client
                .mock_requests()
                .await
                .iter()
                .map(|(m, _)| m.as_str())
                .filter(|method| *method != "thread/turns/list")
                .collect::<Vec<_>>(),
            ["thread/resume", "turn/start"]
        );
    }

    #[tokio::test]
    async fn interrupted_history_is_projected_without_writing_an_end_time_and_the_summary_can_change()
     {
        let (_dir, state, _client, bot) = call_fixture().await;
        let runtime = &state.task_runtime;

        let mut old = example_call();
        old.bot_id = bot.clone();
        state
            .task_store
            .transaction(|t| t.insert_call(&old))
            .unwrap();

        let detail = runtime.call_detail(old.call_id.clone()).await.unwrap();
        assert_eq!(detail["call"]["result"], "failed");
        assert!(detail["call"]["endedAt"].is_null());
        assert!(
            state
                .task_store
                .read(|t| t.call(&old.call_id))
                .unwrap()
                .unwrap()
                .result
                .is_none()
        );

        let mut events = Box::pin(runtime.calls.subscribe(None).await);
        assert_eq!(events.next().await.unwrap()["type"], "snapshot");
        for summary in ["initial", "revised"] {
            runtime
                .call_tool(
                    "pm",
                    "save_call_summary",
                    json!({"callId": old.call_id, "summary": summary}),
                )
                .await
                .unwrap();
            assert_eq!(events.next().await.unwrap()["type"], "history");
        }

        let page: Value = serde_json::from_str(
            &runtime
                .call_tool("pm", "list_calls", json!({}))
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(page["calls"][0]["summary"], "revised");
        assert_eq!(page["calls"][0]["result"], "failed");
    }

    #[tokio::test]
    async fn switching_voice_services_keeps_two_bot_requests_and_one_late_reply_separate() {
        let (_root, state, _, pm) = call_fixture().await;
        let runtime = &state.task_runtime;
        let pm_cwd = state
            .task_store
            .find("pm")
            .unwrap()
            .unwrap()
            .codex_cwd
            .unwrap();

        let mut old = example_call();
        old.bot_id = pm.clone();
        state
            .task_store
            .transaction(|t| t.insert_call(&old))
            .unwrap();

        let mut transcript = Transcript::create(&runtime.calls.root, &old, "Planning", 20).unwrap();
        let driver::Event::Speech(part) = transcript::Fragment::delta(
            transcript::Speaker::User,
            &json!("Ask Docs and Mobile, then let's discuss the calendar."),
            None,
        ) else {
            unreachable!()
        };
        transcript.update(part).unwrap();

        // Use the real Bot prompt and reply paths. Only the native agent replies are fixtures.

        let mut script = Vec::new();

        let mut bots = Vec::new();
        let mut add_turn = |name: &str, cwd: &std::path::Path| {
            script.push(MockCodexResponse::ok(
                "thread/resume",
                resumed_task(name, cwd),
            ));
            script.push(MockCodexResponse::ok(
                "turn/start",
                json!({"turn": {"id": name, "status": "inProgress", "items": []}}),
            ));
        };

        for name in ["docs", "mobile"] {
            let id = Uuid::now_v7().to_string();
            let cwd = state.lifecycle.new_workspace_directory(&id).unwrap();
            let mut task = ManagedTask::new(name, RunBy::Codex, None, None, None);
            task.codex_cwd = Some(cwd.display().to_string());
            state
                .task_store
                .transaction(|t| {
                    t.insert_managed_task(&task)?;
                    t.insert_bot(&id, name)
                })
                .unwrap();
            add_turn(name, &cwd);
            bots.push(id);
        }
        add_turn("pm", pm_cwd.as_ref());
        let night = CodexThreadClient::mock(script);
        runtime.install_test_client(2, night.clone()).await;

        let mut receipts = Vec::new();
        for bot in &bots {
            let sent = runtime
                .execute_mcp_tool(
                    "pm",
                    "send_bot_prompt",
                    json!({"botId": bot, "prompt": "Review the plan."}),
                )
                .await
                .unwrap();
            receipts.push(serde_json::from_str::<Value>(&sent).unwrap());
        }
        assert_ne!(receipts[0]["requestId"], receipts[1]["requestId"]);
        state
            .task_store
            .transaction(|t| t.finish_call(&old.call_id, 30, "completed", None))
            .unwrap();
        let answer = runtime
            .execute_mcp_tool(
                "docs",
                "send_bot_prompt",
                json!({"botId": pm, "replyTo": receipts[0]["requestId"], "prompt": "Docs are ready."}),
            )
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&answer).unwrap()["replyTo"],
            receipts[0]["requestId"]
        );

        let messages: Vec<_> = night
            .mock_requests()
            .await
            .into_iter()
            .filter(|(m, _)| m == "turn/start")
            .map(|(_, p)| p)
            .collect();
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[2]["threadId"], "pm");

        // Reopen the same conversation with a different voice. Serve the captured reply as history.
        let history = json!({
            "data": [{
                "id": "overnight",
                "status": "completed",
                "itemsView": "full",
                "items": [{
                    "id": "late",
                    "type": "userMessage",
                    "content": messages[2]["input"],
                }],
            }],
            "nextCursor": null,
            "backwardsCursor": null,
        });
        let morning = CodexThreadClient::mock(vec![
            MockCodexResponse::ok("thread/resume", resumed_task("pm", pm_cwd.as_ref())),
            MockCodexResponse::ok(
                "turn/start",
                json!({"turn": {"id": "morning", "status": "inProgress", "items": []}}),
            ),
            MockCodexResponse::ok("thread/turns/list", history.clone()),
            MockCodexResponse::ok("thread/turns/list", history),
        ]);
        runtime.install_test_client(3, morning.clone()).await;

        let provider = Provider::Google;
        runtime
            .calls
            .configure(None, Some(provider), Some("test-placeholder".into()))
            .await
            .unwrap();

        let dial = runtime
            .start_call(
                pm.clone(),
                Choice {
                    provider,
                    model: provider.model().into(),
                    voice: "Puck".into(),
                },
            )
            .await
            .unwrap();
        let id = dial["active"]["callId"].as_str().unwrap();
        timeout(Duration::from_secs(3), async {
            while !morning
                .mock_requests()
                .await
                .iter()
                .any(|(m, _)| m == "turn/start")
            {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        let excerpt = context::recent(runtime, id, &morning.driver()).await;
        assert_eq!(
            context::labeled(&excerpt),
            "[Call / User] Ask Docs and Mobile, then let's discuss the calendar."
        );
        let recent = runtime
            .execute_mcp_tool("pm", "list_calls", json!({"limit": 1}))
            .await
            .unwrap();
        let recent: Value = serde_json::from_str(&recent).unwrap();
        assert_eq!(recent["calls"][0]["voiceProvider"], "google");
        let prior = runtime
            .execute_mcp_tool("pm", "list_calls", json!({"cursor": recent["nextCursor"]}))
            .await
            .unwrap();
        let prior: Value = serde_json::from_str(&prior).unwrap();
        assert_eq!(prior["calls"][0]["callId"], old.call_id);
        assert_eq!(prior["calls"][0]["voiceProvider"], "openai");
        assert!(
            std::fs::read_to_string(prior["calls"][0]["transcriptPath"].as_str().unwrap())
                .unwrap()
                .contains("calendar")
        );
        let page = runtime
            .execute_mcp_tool("pm", "read_bot_history", json!({"botId": pm}))
            .await
            .unwrap();
        assert!(page.contains("Docs are ready."));
        assert!(page.contains(receipts[0]["requestId"].as_str().unwrap()));
        assert!(!page.contains(receipts[1]["requestId"].as_str().unwrap()));
        assert!(
            morning
                .mock_requests()
                .await
                .iter()
                .all(|(_, p)| p["threadId"] == "pm")
        );

        runtime.delete_call(old.call_id).await.unwrap();
        assert!(
            context::recent(runtime, id, &morning.driver())
                .await
                .is_empty()
        );
        runtime.finish_call(id, None).await.unwrap();
    }

    async fn call_fixture() -> (tempfile::TempDir, TaskState, CodexThreadClient, String) {
        call_fixture_with(vec![MockCodexResponse::ok(
            "turn/start",
            json!({"turn": {"id": "prepare", "status": "inProgress", "items": []}}),
        )])
        .await
    }

    async fn call_fixture_with(
        prompts: Vec<MockCodexResponse>,
    ) -> (tempfile::TempDir, TaskState, CodexThreadClient, String) {
        let root = tempfile::tempdir().unwrap();

        let bot = Uuid::now_v7().to_string();
        let cwd = root.path().join(".caffold-test/workspaces").join(&bot);

        let mut responses = vec![MockCodexResponse::ok(
            "thread/resume",
            resumed_task("pm", &cwd),
        )];
        responses.extend(prompts);
        let client = CodexThreadClient::mock(responses);
        let state =
            task_state_with_codex_client(RootedFs::new(root.path()).unwrap(), client.clone()).await;
        let mut pm = ManagedTask::new("pm", RunBy::Codex, None, None, None);
        pm.codex_cwd = Some(
            state
                .lifecycle
                .new_workspace_directory(&bot)
                .unwrap()
                .display()
                .to_string(),
        );
        state
            .task_store
            .transaction(|t| {
                t.insert_managed_task(&pm)?;
                t.insert_bot(&bot, "pm")?;
                t.insert_managed_task(&ManagedTask::new("regular", RunBy::Codex, None, None, None))
            })
            .unwrap();
        (root, state, client, bot)
    }

    async fn ask(
        runtime: &TaskRuntime,
        client: &CodexThreadClient,
        task: &str,
        id: i64,
        choices: &[&str],
    ) {
        let request = decode_server_request(
            json!(id),
            "item/commandExecution/requestApproval",
            json!({
                "threadId": task,
                "turnId": "prepare",
                "command": "cargo test",
                "cwd": "/workspace/project",
                "reason": "Run the test suite",
                "availableDecisions": choices,
            }),
        )
        .unwrap();
        runtime.handle_codex_request(client, 1, request).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_rejected_voice_handshake_keeps_the_status_without_the_response_body() {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };

        let (_dir, mut state, _client, bot) = call_fixture().await;
        let runtime = &mut state.task_runtime;
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        runtime.calls.mock_endpoint = Some(format!("ws://{}", server.local_addr().unwrap()));
        let provider = Provider::Openai;
        runtime
            .calls
            .configure(None, Some(provider), Some("test-placeholder".into()))
            .await
            .unwrap();
        let dial = runtime
            .start_call(
                bot,
                Choice {
                    provider,
                    model: provider.model().into(),
                    voice: "yomna".into(),
                },
            )
            .await
            .unwrap();
        let id = dial["active"]["callId"].as_str().unwrap();
        let mut updates = runtime.calls.updates.subscribe();
        runtime
            .call_tool(
                "pm",
                "submit_call_context",
                json!({"callId": id, "context": "hello"}),
            )
            .await
            .unwrap();
        timeout(Duration::from_secs(5), async {
            let (mut socket, _) = server.accept().await.unwrap();
            let mut headers = Vec::new();
            while !headers.ends_with(b"\r\n\r\n") {
                headers.push(socket.read_u8().await.unwrap());
            }
            let headers = String::from_utf8(headers).unwrap().to_lowercase();
            assert!(headers.contains("authorization: bearer test-placeholder"));
            socket
                .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 6\r\n\r\nsecret")
                .await
                .unwrap();
            socket.shutdown().await.unwrap();
            while updates.recv().await.unwrap()["ended"] != id {}
        })
        .await
        .unwrap();
        let row = &runtime.call_detail(id.to_string()).await.unwrap()["call"];
        assert_eq!(row["result"], "failed");
        assert!(row["connectedAt"].is_null());
        assert_eq!(row["reason"], "Voice access denied. (HTTP 403)");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn loopback_call_preserves_bot_approval_ownership_and_transcript_across_windows() {
        timeout(Duration::from_secs(10), loopback_call())
            .await
            .unwrap();
    }

    async fn loopback_call() {
        use crate::app::auth::VerifiedDevice;
        use axum::Extension;
        use futures_util::SinkExt;
        use tokio::net::TcpListener;
        use tokio_tungstenite::{accept_async, tungstenite::Message};

        let (prepare, release) = MockCodexResponse::gated_ok(
            "turn/start",
            json!({"turn":{"id":"prepare","status":"inProgress","items":[]}}),
        );
        let internal = SentByAgent::VoiceCall {
            call_id: "old".into(),
            kind: "prepare".into(),
        }
        .prompt("private");
        let history = json!({"data": [
            {"id":"internal","status":"completed","startedAt":4,"items":[
                {"id":"i","type":"userMessage","content":[{"type":"text","text":internal}]},
                {"id":"j","type":"agentMessage","text":"private"}
            ]},
            {"id":"direct","status":"completed","startedAt":2,"items":[
                {"id":"u","type":"userMessage","content":[{"type":"text","text":"다음은?\n\nAttached files:\n- .caffold/uploads/private/file"}]},
                {"id":"p","type":"agentMessage","text":"private","phase":"commentary"},
                {"id":"t","type":"commandExecution","command":"private"},
                {"id":"a","type":"agentMessage","text":"둘째 안","phase":"final_answer"}
            ]}
        ],"nextCursor":null});
        let (_dir, mut state, client, bot) = call_fixture_with(vec![
            prepare,
            MockCodexResponse::ok("thread/turns/list", history),
        ])
        .await;
        let app = routes::router(state.clone()).layer(Extension(VerifiedDevice::fixture()));
        let host = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = host.local_addr().unwrap();
        let service = tokio::spawn(async move { axum::serve(host, app).await.unwrap() });
        let runtime = &mut state.task_runtime;
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        runtime.calls.mock_endpoint = Some(format!("ws://{}", server.local_addr().unwrap()));
        let provider = Provider::Openai;
        runtime
            .calls
            .configure(None, Some(provider), Some("test-placeholder".into()))
            .await
            .unwrap();

        let dial = runtime
            .start_call(
                bot.clone(),
                Choice {
                    provider,
                    model: provider.model().into(),
                    voice: "marin".into(),
                },
            )
            .await
            .unwrap();
        let id = dial["active"]["callId"].as_str().unwrap();
        assert!(runtime.calls.guard_removal("pm").await.is_err());
        assert!(runtime.delete_call(id.to_string()).await.is_err());
        use tokio_tungstenite::{connect_async, tungstenite::client::IntoClientRequest};
        let mut request = format!("ws://{address}/api/calls/{id}/socket")
            .into_client_request()
            .unwrap();
        request
            .headers_mut()
            .insert("origin", format!("http://{address}").parse().unwrap());

        assert_eq!(dial["active"]["progress"], "preparing");
        let mut states = runtime.calls.updates.subscribe();

        let mut events = runtime.events.subscribe();
        ask(runtime, &client, "pm", 71, &["accept", "decline"]).await;
        loop {
            let e = events.recv().await.unwrap().event;
            if e.event_type == "approval_resolved" {
                assert_eq!(e.payload.unwrap()["source"], "callPolicy");
                break;
            }
        }
        assert_eq!(
            client.mock_server_responses().await,
            [(json!(71), json!({"decision": "decline"}))]
        );

        let mut wire = accept_async(server.accept().await.unwrap().0)
            .await
            .unwrap();
        let start = wire.next().await.unwrap().unwrap().into_text().unwrap();
        let session: Value = serde_json::from_str(&start).unwrap();
        assert_eq!(
            session["session"]["input"][0]["content"][0]["text"],
            "Historical excerpt only:\n[Chat / User] 다음은?\n[Chat / Bot] 둘째 안"
        );
        assert!(!start.contains("private"));
        assert!(!start.contains("Continue the existing plan"));
        assert!(!start.contains("cargo test"));

        let listeners = runtime.calls.updates.receiver_count();
        wire.send(Message::text(
            json!({"type": "session.started"}).to_string(),
        ))
        .await
        .unwrap();
        // Let the service reach the caller wait before authenticating the socket.
        while runtime.calls.updates.receiver_count() == listeners {
            tokio::task::yield_now().await;
        }
        {
            let slot = runtime.calls.active.lock().await;
            assert!(slot.as_ref().unwrap().row.connected_at.is_none());
        }

        let mut browser = connect_async(request.clone()).await.unwrap().0;
        browser
            .send(Message::text(dial["owner"].as_str().unwrap()))
            .await
            .unwrap();
        let hello = wire.next().await.unwrap().unwrap().into_text().unwrap();
        assert!(hello.contains("Greet"));
        let live = loop {
            let state = states.recv().await.unwrap();
            if state["active"]["status"] == "live" {
                break state;
            }
        };
        assert_eq!(live["active"]["progress"], "waiting");
        assert_eq!(states.recv().await.unwrap()["type"], "history");
        assert_eq!(
            runtime.last_voice(bot.clone()).await.unwrap()["voice"],
            "marin"
        );
        browser
            .send(Message::Binary(vec![0, 0, 0, 0].into()))
            .await
            .unwrap();
        let message = wire.next().await.unwrap().unwrap().into_text().unwrap();
        assert!(message.contains("session.input_audio.append"));
        wire.send(Message::text(
            json!({"type": "session.output_audio.delta", "delta": "AQI="}).to_string(),
        ))
        .await
        .unwrap();
        assert_eq!(
            browser.next().await.unwrap().unwrap().into_data().as_ref(),
            &[1, 2]
        );
        // First audio in both directions precedes even the Bot's turn receipt.
        release.send(()).unwrap();
        let context = json!({"callId": id, "context": "Continue the existing plan"});
        runtime
            .call_tool("pm", "submit_call_context", context.clone())
            .await
            .unwrap();
        assert!(
            runtime
                .call_tool("pm", "submit_call_context", context)
                .await
                .is_err()
        );
        let supplement = wire.next().await.unwrap().unwrap().into_text().unwrap();
        assert!(supplement.contains("session.thinking.append"));
        assert!(supplement.contains("Continue the existing plan"));
        let reply = states.recv().await.unwrap();
        assert_eq!(reply["active"]["status"], "live");
        assert_eq!(reply["active"]["progress"], Value::Null);
        let mut observer = Box::pin(runtime.calls.subscribe(Some(id.into())).await);
        assert_eq!(observer.next().await.unwrap()["active"], reply["active"]);
        wire.send(Message::text(
            json!({"type": "session.input_transcript.delta", "delta": "Yesterday"}).to_string(),
        ))
        .await
        .unwrap();
        assert_eq!(observer.next().await.unwrap()["line"]["text"], "Yesterday");
        let mut reconnected = Box::pin(runtime.calls.subscribe(Some(id.into())).await);
        assert_eq!(
            reconnected.next().await.unwrap()["lines"][0]["text"],
            "Yesterday"
        );
        wire.send(Message::text(
            json!({"type": "session.input_transcript.delta", "delta": "?"}).to_string(),
        ))
        .await
        .unwrap();
        let line = reconnected.next().await.unwrap();
        assert_eq!(line["line"]["index"], 0);
        assert_eq!(line["line"]["text"], "Yesterday?");
        for key in ["1", "2"] {
            wire.send(Message::text(
                json!({"type": "session.delegation.created", "delegation": {"id": key}})
                    .to_string(),
            ))
            .await
            .unwrap();
        }
        for delegation in [Some("2"), Some("1"), None] {
            let mut args = json!({"callId": id, "message": "Real reply received"});
            if let Some(key) = delegation {
                args["delegationId"] = json!(key)
            }
            runtime
                .call_tool("pm", "send_call_message", args)
                .await
                .unwrap();
            let msg = wire.next().await.unwrap().unwrap().into_text().unwrap();
            let msg: Value = serde_json::from_str(&msg).unwrap();
            assert_eq!(msg["delegation_id"].as_str(), delegation);
        }
        ask(runtime, &client, "pm", 74, &["accept", "cancel"]).await;
        let notice = wire.next().await.unwrap().unwrap().into_text().unwrap();
        let notice: Value = serde_json::from_str(&notice).unwrap();
        assert_eq!(notice["type"], "session.commentary.append");
        assert!(notice["delegation_id"].is_null());
        assert!(notice["content"].as_str().unwrap().contains("stopped"));
        assert!(!notice.to_string().contains("cargo test"));
        assert!(runtime.pending_for_call("regular").await.is_empty());
        assert!(runtime.calls.in_call("pm").await);
        assert_eq!(
            client.mock_server_responses().await[1],
            (json!(74), json!({"decision":"cancel"}))
        );

        ask(runtime, &client, "regular", 72, &["accept", "decline"]).await;
        while runtime.pending_for_call("pm").await.is_empty() {
            tokio::task::yield_now().await
        }
        let query = json!({"callId": id});
        let answer =
            json!({"callId": id, "taskId": "regular", "approvalId": "72", "decision": "allow"});
        browser
            .send(Message::text(r#"{"mute":true}"#))
            .await
            .unwrap();
        assert_eq!(reconnected.next().await.unwrap()["active"]["muted"], true);
        browser
            .send(Message::text(r#"{"pause":true}"#))
            .await
            .unwrap();
        assert_eq!(
            reconnected.next().await.unwrap()["active"]["status"],
            "paused"
        );
        browser.close(None).await.unwrap();
        assert_eq!(
            reconnected.next().await.unwrap()["active"]["status"],
            "reconnecting"
        );

        let mut browser = connect_async(request).await.unwrap().0;
        browser
            .send(Message::text(dial["owner"].as_str().unwrap()))
            .await
            .unwrap();
        assert_eq!(
            reconnected.next().await.unwrap()["active"]["status"],
            "paused"
        );
        assert!(
            runtime
                .call_tool("pm", "list_pending_approvals", query.clone())
                .await
                .is_err()
        );
        assert!(
            runtime
                .call_tool("pm", "respond_to_approval", answer.clone())
                .await
                .is_err()
        );
        browser
            .send(Message::text(r#"{"pause":false}"#))
            .await
            .unwrap();
        let resumed = reconnected.next().await.unwrap();
        assert_eq!(resumed["active"]["muted"], true);
        assert_eq!(resumed["active"]["status"], "live");
        assert_eq!(resumed["active"]["progress"], Value::Null);
        let list = runtime
            .call_tool("pm", "list_pending_approvals", query)
            .await
            .unwrap();
        assert!(list.contains("cargo test"));
        assert_eq!(
            serde_json::from_str::<Value>(&list).unwrap()["approvals"][0]["approvalId"],
            "72"
        );

        let (one, two) = tokio::join!(
            runtime.call_tool("pm", "respond_to_approval", answer.clone()),
            runtime.call_tool("pm", "respond_to_approval", answer.clone())
        );
        assert_ne!(one.is_ok(), two.is_ok(), "{one:?}, {two:?}");
        assert_eq!(
            client.mock_server_responses().await[2..],
            [(json!(72), json!({"decision": "accept"}))]
        );

        runtime.finish_call(id, None).await.unwrap();
        assert!(matches!(
            browser.next().await.unwrap().unwrap(),
            Message::Close(_)
        ));
        service.abort();
        runtime.calls.guard_removal("pm").await.unwrap();

        let detail = runtime.call_detail(id.into()).await.unwrap();
        assert_eq!(detail["call"]["result"], "completed");
        assert_eq!(detail["lines"].as_array().unwrap().len(), 1);

        let path = transcript::path(&runtime.calls.root, id).unwrap();
        assert!(path.is_file());
        let history = runtime
            .call_tool("pm", "list_calls", json!({}))
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&history).unwrap()["calls"][0]["transcriptPath"],
            json!(path)
        );
        assert!(
            !std::fs::read_to_string(&path)
                .unwrap()
                .contains("delegation")
        );
        assert!(
            runtime
                .call_tool(
                    "pm",
                    "send_call_message",
                    json!({"callId": id, "message": "late"})
                )
                .await
                .is_err()
        );

        let staged = runtime
            .calls
            .stage_bot_files(&runtime.task_store, &bot)
            .unwrap();
        assert!(!path.exists());
        drop(staged);
        assert!(path.is_file());
        runtime.delete_call(id.to_string()).await.unwrap();
        assert!(!path.exists());
        ask(runtime, &client, "pm", 73, &["accept", "decline"]).await;
        while runtime.pending_for_call("regular").await.is_empty() {
            tokio::task::yield_now().await
        }
        assert_eq!(client.mock_server_responses().await.len(), 3);
    }
}
