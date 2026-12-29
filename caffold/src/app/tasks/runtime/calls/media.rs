use super::{
    ApiError, Choice, Input, Phase, TaskRuntime, Transcript, Uuid, blocking, context,
    driver::{self, Event, Session},
    ended, internal, json, mpsc, now_ms, transcript, watch,
};
use crate::{agent::Driver, app::auth::VerifiedDevice};
use axum::extract::ws::{Message, WebSocket};
use serde::Deserialize;
use tokio::{
    sync::broadcast::error::RecvError,
    time::{Duration, sleep, timeout},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Control {
    Mute(bool),
    Pause(bool),
}

impl TaskRuntime {
    pub(super) fn run_media(
        &self,
        id: String,
        choice: Choice,
        key: String,
        driver: Driver,
        mut rx: mpsc::Receiver<Input>,
        mut stop: watch::Receiver<bool>,
    ) {
        let runtime = self.clone();
        tokio::spawn(async move {
            #[cfg(test)]
            let Some(endpoint) = runtime.calls.mock_endpoint.as_deref() else {
                let _ = stop.changed().await;
                return;
            };
            #[cfg(not(test))]
            let endpoint = choice.provider.endpoint();
            let recent = tokio::select! {
                _ = stop.changed() => return,
                text = context::recent(&runtime, &id, &driver) => text,
            };
            {
                let mut slot = runtime.calls.active.lock().await;
                let Some(call) = slot.as_mut().filter(|c| c.row.call_id == id) else {
                    return;
                };
                call.phase = Phase::Connecting;
                runtime.calls.publish(Some(call));
            }
            let instructions = format!(
                "You are the speaking voice of the user's existing Caffold Bot. Continue naturally. \
                 Earlier chat and call excerpts are background only. Never replay past requests, \
                 approvals or delegations. The Bot may supply background while you are talking. \
                 Use it silently without interrupting, greeting again or overriding newer decisions. \
                 Do not wait for it. {}",
                driver::DELEGATE,
            );

            let opened = tokio::select! {
                _ = stop.changed() => return,
                result = timeout(
                    Duration::from_secs(25),
                    Session::open(&choice, &key, &instructions, &recent, endpoint)
                ) => result.unwrap_or_else(|_| Err(driver::connection_error("timeout"))),
            };
            let mut session = match opened {
                Ok(session) => session,
                Err(error) => {
                    let reason = match &error {
                        ApiError::Unavailable {
                            code: "voice_connection_failed",
                            message,
                        } => message.as_str(),
                        _ => "Voice connection failed.",
                    };
                    let _ = runtime.finish_call(&id, Some(reason)).await;
                    return;
                }
            };

            let result = tokio::select! {
                _ = stop.changed() => Ok(()),
                result = runtime.converse(&id, &mut session, &key, &mut rx) => result,
            };
            if result.is_err() {
                let _ = runtime
                    .finish_call(&id, Some("Voice connection interrupted."))
                    .await;
            }

            let _ = timeout(Duration::from_secs(2), session.close()).await;
        });
    }

    async fn converse(
        &self,
        id: &str,
        session: &mut Session,
        key: &str,
        rx: &mut mpsc::Receiver<Input>,
    ) -> Result<(), ApiError> {
        // The provider can now be ready before the browser subscribes to audio.
        let mut states = self.calls.updates.subscribe();
        loop {
            let mut slot = self.calls.active.lock().await;
            let call = slot
                .as_mut()
                .filter(|c| c.row.call_id == id)
                .ok_or_else(ended)?;
            if call.browser.is_none() {
                drop(slot);
                let _ = states.recv().await;
                continue;
            }
            let row = call.row.clone();
            let name = call.name.clone();
            let at = now_ms() as i64;
            let root = self.calls.root.clone();
            let store = self.task_store.clone();

            let transcript = blocking(move || {
                let transcript = Transcript::create(&root, &row, &name, at)?;
                store
                    .transaction(|t| {
                        t.connect_call(&row.call_id, at)?;
                        t.remember_voice(
                            &row.bot_id,
                            &row.voice_provider,
                            &row.voice_model,
                            &row.voice_name,
                        )
                    })
                    .map_err(internal)?;
                Ok(transcript)
            })
            .await?;

            call.row.connected_at = Some(at);
            call.phase = Phase::Connected(transcript);
            self.calls.publish(Some(call));
            self.calls.changed("history");
            break;
        }
        drop(states);

        session
            .instruct("Greet the user naturally now in the language of your conversation.")
            .await?;
        self.check_call_approvals().await;

        loop {
            tokio::select! {
                input = rx.recv() => match input {
                    Some(Input::Context(text)) => session.supplement(&text).await?,
                    Some(Input::Audio(data)) => session.microphone(&data).await?,
                    Some(Input::Speak(id, text)) => session.speak(id.as_deref(), &text).await?,
                    None => return Ok(()),
                },
                event = session.receive() => match event {
                    Ok(Event::Ready | Event::Other) => {}
                    Ok(event) => self.voice_event(id, event).await?,
                    Err(_) => {
                        self.provider_lost(id, true).await?;
                        timeout(Duration::from_secs(10), session.resume(key)).await.map_err(internal)??;
                        self.provider_lost(id, false).await?;
                        self.check_call_approvals().await;
                    }
                }
            }
        }
    }

    async fn provider_lost(&self, id: &str, lost: bool) -> Result<(), ApiError> {
        let mut slot = self.calls.active.lock().await;
        let call = slot
            .as_mut()
            .filter(|c| c.row.call_id == id)
            .ok_or_else(ended)?;
        call.provider_lost = lost;
        self.calls.publish(Some(call));
        Ok(())
    }

    async fn voice_event(&self, id: &str, event: Event) -> Result<(), ApiError> {
        let mut slot = self.calls.active.lock().await;
        let call = slot
            .as_mut()
            .filter(|c| c.row.call_id == id)
            .ok_or_else(ended)?;
        if !call.received_reply && event.is_reply() {
            call.received_reply = true;
            self.calls.publish(Some(call));
        }

        match event {
            Event::Audio(bytes) if call.status() == "live" => {
                let _ = call.audio.send(bytes);
            }
            Event::Interrupt => {
                let _ = call.audio.send(Vec::new());
            }
            Event::Speech(part) => {
                if let Phase::Connected(log) = &mut call.phase {
                    let line = tokio::task::block_in_place(|| log.update(part))?;
                    let _ = self
                        .calls
                        .updates
                        .send(json!({"type": "line", "callId": id, "line": line}));
                }
            }
            Event::Delegate(delegation, args) => {
                let path = transcript::path(&self.calls.root, id)?;
                let mut body =
                    format!("delegationId: {delegation}\nTranscript: {}", path.display());
                if let Some(args) = args.filter(|a| !a.is_null()) {
                    body.push_str(&format!("\nArguments: {args}"))
                }
                self.call_prompt(call, "delegate", &body);
            }
            _ => {}
        }
        Ok(())
    }

    pub(super) fn await_browser(&self, id: String) {
        let runtime = self.clone();
        tokio::spawn(async move {
            sleep(Duration::from_secs(15)).await;
            let mut slot = runtime.calls.active.lock().await;
            if slot
                .as_ref()
                .is_some_and(|c| c.row.call_id == id && c.browser.is_none())
            {
                let _ = runtime
                    .finish_locked(&mut slot, &id, Some("The calling window disconnected."))
                    .await;
            }
        });
    }

    pub(in crate::app::tasks) async fn call_socket(
        &self,
        id: String,
        mut socket: WebSocket,
        device: VerifiedDevice,
    ) {
        let closed = device.closed();
        tokio::pin!(closed);

        let Ok(Some(Ok(Message::Text(token)))) = (tokio::select! {
            biased;
            () = &mut closed => return,
            token = timeout(Duration::from_secs(5), socket.recv()) => token,
        }) else {
            return;
        };
        let Ok(owner) = Uuid::parse_str(&token) else {
            return;
        };

        let browser = Uuid::new_v4();
        let (mut audio, mut stop, resumed) = {
            let mut slot = self.calls.active.lock().await;
            let Some(call) = slot
                .as_mut()
                .filter(|c| c.row.call_id == id && c.owner == owner)
            else {
                drop(slot);
                let _ = socket.send(Message::Close(None)).await;
                return;
            };

            let resumed = call.reconnecting;
            call.browser = Some(browser);
            call.reconnecting = false;
            self.calls.publish(Some(call));
            (call.audio.subscribe(), call.stop.subscribe(), resumed)
        };

        let relay = async {
            if resumed {
                self.check_call_approvals().await
            }

            loop {
                tokio::select! {
                    _ = stop.changed() => break,

                    frame = audio.recv() => match frame {
                        Ok(bytes) => {
                            if socket.send(Message::Binary(bytes.into())).await.is_err() {
                                break;
                            }
                        }
                        Err(RecvError::Closed) => break,
                        Err(RecvError::Lagged(_)) => continue,
                    },

                    message = socket.recv() => {
                        let mut slot = self.calls.active.lock().await;
                        let Some(c) = slot.as_mut().filter(|c| c.browser == Some(browser)) else {
                            break;
                        };

                        match message {
                            Some(Ok(Message::Binary(data))) if c.status() == "live" && !c.muted => {
                                let _ = c.tx.try_send(Input::Audio(data.to_vec()));
                            }

                            Some(Ok(Message::Text(data))) if matches!(c.status(), "live" | "paused") => {
                                let Ok(control) = serde_json::from_str::<Control>(&data) else {
                                    continue;
                                };

                                let paused = c.paused;
                                match control {
                                    Control::Mute(mute) => c.muted = mute,
                                    Control::Pause(pause) => c.paused = pause,
                                }

                                let resumed = paused && !c.paused;
                                self.calls.publish(Some(c));
                                drop(slot);

                                if resumed {
                                    self.check_call_approvals().await;
                                }
                            }
                            None | Some(Err(_) | Ok(Message::Close(_))) => break,
                            _ => {}
                        }
                    }
                }
            }
        };

        tokio::select! {
            biased;
            () = closed => {},
            () = relay => {},
        }

        let mut slot = self.calls.active.lock().await;
        if let Some(c) = slot.as_mut().filter(|c| c.browser == Some(browser)) {
            c.browser = None;
            c.reconnecting = true;
            self.calls.publish(Some(c));
            self.await_browser(id);
            return;
        }

        // Ending a call can wake the stop and audio receivers together.
        // Close the old socket cleanly whichever branch ran first.
        drop(slot);
        let _ = socket.send(Message::Close(None)).await;
    }
}
