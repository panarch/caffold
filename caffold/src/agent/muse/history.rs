//! Read-only history never claims the drive lease or changes the session config.

use super::{
    AgentError, Binding, Connection, MuseClient, Result, View,
    erase::directory_id,
    failed, field,
    settings::{ASK, session_options},
    view::{failure, status, terminal, timestamp},
};
use crate::agent::BackgroundWork;
use crate::agent::driver::unknown_writer;
use crate::agent::{
    Conversation, ThreadStatus, TurnOptions, TurnPage, TurnStatus,
    fork::{ForkRevision, ForkSource, ForkSourceId},
    history::RecordedPage,
};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

#[derive(Debug, PartialEq)]
pub(in crate::agent) struct Revision {
    pub(super) owner: Option<String>,
    pub(super) native_id: String,
    pub(super) directory: (u64, u64),
    turn_count: u64,
    active_turn: Option<String>,
    cursor: String,
}

impl MuseClient {
    pub(in crate::agent) async fn handoff_source(
        &self,
        task: &str,
    ) -> Result<Option<Conversation>> {
        match self.describe(task).await? {
            Some(source) => Ok(Some(source)),
            None if self.has_unobserved_writer(task).await? => Err(unknown_writer()),
            None => Ok(None),
        }
    }

    pub(crate) async fn read_turns(
        &self,
        task: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<TurnPage> {
        let binding = self.binding(task)?;
        let connection = self.connection().await?;

        let body = connection.read(&binding, true).await?;
        connection.history(task, &body).await?.page(cursor, limit)
    }

    pub(crate) async fn read_recorded_history(
        &self,
        task: &str,
        before: Option<&str>,
    ) -> Result<RecordedPage> {
        let binding = self.binding(task)?;
        let connection = self.connection().await?;

        let body = connection.read(&binding, true).await?;
        Ok(RecordedPage {
            identity: format!("muse:{}", binding.native_id),
            page: connection.history(task, &body).await?.page(before, 1)?,
            warnings: vec![],
        })
    }

    pub(crate) async fn working_directory(&self, task: &str) -> Result<String> {
        Ok(self.binding(task)?.cwd)
    }

    pub(crate) async fn describe(&self, task: &str) -> Result<Option<Conversation>> {
        let Some(b) = self.bindings()?.read(task)? else {
            return Ok(None);
        };
        let c = self.connection().await?;

        match c.read(&b, false).await {
            Ok(v) => {
                let mut conversation = b.conversation(&v["session"])?;
                conversation.background_work =
                    super::background::session_work(c.background_work(&v["session"]).await?);

                Ok(Some(conversation))
            }
            Err(AgentError::ConversationGone(_)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    pub(crate) async fn running(&self, task: &str) -> Result<bool> {
        Ok(self.describe(task).await?.is_some_and(|c| {
            c.background_work.is_active() || matches!(c.status, ThreadStatus::Active { .. })
        }))
    }

    pub(crate) async fn has_unobserved_writer(&self, task: &str) -> Result<bool> {
        if self
            .sessions()
            .values()
            .any(|s| s.task == task && matches!(s.state, super::Watch::Live(_)))
        {
            return Ok(false);
        }

        self.running(task).await
    }

    pub(crate) async fn conversation_exists(&self, task: &str) -> Result<bool> {
        Ok(self.describe(task).await?.is_some())
    }

    pub(crate) async fn owns_fork_source(&self, task: &str, native: &str) -> Result<bool> {
        Ok(self
            .bindings()?
            .read(task)?
            .is_some_and(|b| b.native_id == native))
    }

    pub(crate) async fn read_fork_source(
        &self,
        source: ForkSourceId<'_>,
        with_turns: bool,
    ) -> Result<ForkSource> {
        let id = source.id();
        let owner = match source {
            ForkSourceId::Task(task) => Some(task),
            ForkSourceId::Native { owner, .. } => owner,
        };

        let binding = owner.map(|task| self.binding(task)).transpose()?;
        if let Some(b) = &binding
            && (b.erasing || (id != b.task_id && id != b.native_id))
        {
            return Err(failed("The Muse source session changed."));
        }

        let connection = self.connection().await?;
        let native = binding.as_ref().map_or(id, |b| b.native_id.as_str());
        let reply = connection.read_session(native, with_turns).await?;
        let session = &reply["session"];
        let (mut conversation, settings, directory) = if let Some(b) = binding.as_ref() {
            (
                b.conversation(session)?,
                session_options(&b.settings, session),
                b.directory,
            )
        } else {
            // External history never acquires a Task, a drive lease or MCP credentials.
            let (path, directory) = connection.session_log(session)?;

            let cwd = session["workspaceRoot"].as_str().unwrap_or_default();
            let settings = TurnOptions {
                model: session["modelId"].as_str().map(String::from),
                permission_mode: Some(ASK.into()),
                ..TurnOptions::default()
            };
            (conversation(id, cwd, &path, session)?, settings, directory)
        };
        conversation.id = id.into();
        conversation.background_work =
            super::background::session_work(connection.background_work(session).await?);

        let turns_page = if with_turns {
            Some(connection.history(id, &reply).await?.page(None, 4)?)
        } else {
            None
        };

        // Forking touches the parent's metadata timestamp even though the
        // conversation did not change. Use the native view cut instead.
        Ok(ForkSource {
            conversation,
            turns_page,
            settings,
            revision: ForkRevision::Muse(Revision {
                owner: owner.map(String::from),
                native_id: native.into(),
                directory,
                turn_count: session["turnCount"]
                    .as_u64()
                    .ok_or_else(|| failed("Invalid Muse turn count."))?,
                active_turn: session["activeTurnId"].as_str().map(String::from),
                cursor: field(&reply, "viewCursor")?.into(),
            }),
        })
    }
}

impl Connection {
    pub(super) async fn read(&self, b: &Binding, items: bool) -> Result<Value> {
        let reply = self.read_session(&b.native_id, items).await?;
        b.verify(&reply["session"])?;
        Ok(reply)
    }

    async fn read_session(&self, native: &str, items: bool) -> Result<Value> {
        let reply = self
            .call(
                "session/read",
                json!({"sessionId": native, "excludeItems": !items}),
            )
            .await?;
        if field(&reply["session"], "sessionId")? != native {
            return Err(failed("Muse returned a different session."));
        }

        Ok(reply)
    }

    pub(super) fn session_log(&self, session: &Value) -> Result<(PathBuf, (u64, u64))> {
        let native = field(session, "sessionId")?;
        let path = Path::new(field(session, "path")?);
        if !path.is_absolute() || !path.symlink_metadata().map_err(failed)?.is_file() {
            return Err(failed("Invalid Muse session log."));
        }

        // The daemon can report /tmp while its home resolves to /private/tmp.
        let log = path.canonicalize().map_err(failed)?;
        let dir = log
            .parent()
            .ok_or_else(|| failed("Invalid Muse session path."))?;
        if !dir.starts_with(self.home.join("sessions"))
            || dir.file_name() != Some(native.as_ref())
            || log != dir.join("session.jsonl")
        {
            return Err(failed("The Muse session log does not match its ID."));
        }

        let directory = directory_id(dir)?;
        Ok((log, directory))
    }

    /// Inline history has the items but lacks context and earlier turn outcomes.
    /// A snapshot has context but only the latest outcome, and an anchored
    /// snapshot can omit older items too. Replay only up to the read's cut.
    pub(super) async fn history(&self, task: &str, body: &Value) -> Result<View> {
        if body["history"]["mode"] == "inline"
            && body["session"]["turnCount"] == 1
            && body["session"]["activeTurnId"].is_null()
            && body["lastTurn"]["turnId"].is_string()
        {
            // A single read-only turn needs no earlier outcomes or live meter.
            return View::new(task).with_snapshot(body);
        }

        self.resume_history(task, body).await
    }

    pub(super) async fn resume_history(&self, task: &str, body: &Value) -> Result<View> {
        let history = &body["history"];
        let session = &body["session"];
        let count = session["turnCount"].as_u64();
        let empty = count == Some(0) && session["activeTurnId"].is_null();
        let single = count == Some(1)
            && body["lastTurn"]["turnId"].is_string()
            && session["activeTurnId"].is_null();

        if empty || (history["mode"] == "snapshot" && (single || count == Some(0))) {
            return View::new(task).with_snapshot(body);
        }
        let head = field(body, "viewCursor")?;
        let native = field(&body["session"], "sessionId")?;
        let mut view = View::new(task);
        let mut params = json!({"sessionId": native, "direction": "forward", "limit": 500});

        let mut seen = HashSet::new();
        loop {
            let page = self.call("view/page", params.clone()).await?;
            if view.replay_page(native, head, &page)? {
                return view.with_snapshot(body);
            }

            let next = field(&page, "nextCursor")?;
            if !seen.insert(next.to_owned()) {
                return Err(failed("Muse returned the same history page twice."));
            }
            params["cursor"] = json!(next);
        }
    }
}

impl Binding {
    pub(super) fn verify(&self, s: &Value) -> Result<()> {
        let path = Path::new(field(s, "path")?);
        if field(s, "sessionId")? != self.native_id
            || path.canonicalize().map_err(failed)? != self.log
            || !path.symlink_metadata().map_err(failed)?.is_file()
            || directory_id(
                self.log
                    .parent()
                    .ok_or_else(|| failed("Invalid Muse session path."))?,
            )? != self.directory
        {
            return Err(AgentError::Held(
                "Muse session identity has changed.".into(),
            ));
        }

        Ok(())
    }

    pub(super) fn conversation(&self, s: &Value) -> Result<Conversation> {
        self.verify(s)?;
        conversation(&self.task_id, &self.cwd, &self.log, s)
    }
}

fn conversation(id: &str, cwd: &str, log: &Path, s: &Value) -> Result<Conversation> {
    let time = |k: &str| s[k].as_str().and_then(timestamp);
    let approval = s["needsInputReasons"]
        .as_array()
        .is_some_and(|r| r.iter().any(|v| v == "approvalPending"));

    Ok(Conversation {
        id: id.into(),
        title: s["name"]
            .as_str()
            .or_else(|| s["title"].as_str())
            .map(String::from),
        preview: s["firstUserPrompt"].as_str().unwrap_or_default().to_owned(),
        status: status(field(s, "status")?, approval)?,
        background_work: BackgroundWork::None,
        cwd: cwd.into(),
        transcript_path: Some(log.to_string_lossy().into_owned()),
        created_at_ms: time("createdAt").unwrap_or_default(),
        updated_at_ms: time("updatedAt").unwrap_or_default(),
        recency_at_ms: time("lastActivityAt"),
        turns: vec![],
    })
}

impl View {
    fn with_snapshot(mut self, body: &Value) -> Result<Self> {
        let history = &body["history"];
        let state = &history["snapshot"]["state"];
        if !state["contextUsage"].is_null() {
            self.read_context(&state["contextUsage"]);
        }

        // The latest live item can be ahead of the durable item revisions.
        let items = match field(history, "mode")? {
            "inline" => Some(&history["items"]),
            "snapshot" => Some(&state["items"]),
            "anchoredSnapshot" => state.get("items"),
            "none" => None,
            _ => return Err(failed("Muse history is unavailable.")),
        };

        if let Some(items) = items {
            for item in items
                .as_array()
                .ok_or_else(|| failed("Incomplete Muse snapshot."))?
            {
                self.fold("item/completed", &json!({"item": item}))?;
            }
        }

        if body["lastTurn"]["turnId"].is_string() {
            self.finish_recorded_turn(&body["lastTurn"])?;
        }
        if let Some(active) = body["session"]["activeTurnId"].as_str() {
            self.turn(active);
        }

        Ok(self)
    }

    fn finish_recorded_turn(&mut self, params: &Value) -> Result<()> {
        let id = field(params, "turnId")?;
        let turn = self.turn(id);
        if turn.status != TurnStatus::InProgress {
            return Ok(());
        }
        turn.status = terminal(field(params, "terminal")?)?;
        turn.completed_at_ms = turn.items.iter().rev().find_map(|i| i.observed_at_ms);

        if turn.status == TurnStatus::Failed {
            turn.items.push(failure(id, &params["error"]));
        }
        Ok(())
    }

    fn replay_page(&mut self, native: &str, head: &str, page: &Value) -> Result<bool> {
        let events = page["events"]
            .as_array()
            .ok_or_else(|| failed("Incomplete Muse history page."))?;
        for event in events {
            let params = &event["params"];
            if field(params, "sessionId")? != native {
                return Err(failed("Muse returned another session's history."));
            }

            match field(event, "method")? {
                "turn/started" => {
                    self.turn(field(params, "turnId")?);
                }
                "turn/completed" => self.finish_recorded_turn(params)?,
                "session/contextUsage" => self.read_context(params),
                method @ ("item/started" | "item/updated" | "item/completed") => {
                    self.fold(method, params)?;
                }
                "view/gap" => return Err(failed("Muse history was interrupted.")),
                _ => {}
            }

            if field(params, "viewCursor")? == head {
                return Ok(true);
            }
        }

        Ok(false)
    }

    pub(super) fn page(&self, before: Option<&str>, limit: usize) -> Result<TurnPage> {
        let end = match before {
            None => self.turns.len(),
            Some(cursor) => self
                .turns
                .iter()
                .position(|t| t.id == cursor)
                .ok_or_else(|| failed("Muse history has changed. Reopen this Task."))?,
        };

        let start = end.saturating_sub(limit.max(1));
        Ok(TurnPage {
            turns: self.turns[start..end].iter().rev().cloned().collect(),
            next_cursor: (start > 0).then(|| self.turns[start].id.clone()),
            backwards_cursor: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::SessionEventKind;

    #[test]
    fn paging_does_not_merge_equal_prompts_or_depend_on_the_native_item_id() {
        let body = json!({
            "session": {"turnCount": 2, "status": "idle"},
            "history": {
                "mode": "inline",
                "items": [
                    {
                        "itemId": "1",
                        "commandId": "a",
                        "turnId": "turn1",
                        "kind": "userMessage",
                        "text": "again",
                        "status": "completed",
                        "revision": 1
                    },
                    {
                        "itemId": "2",
                        "commandId": "b",
                        "turnId": "turn2",
                        "kind": "userMessage",
                        "text": "again",
                        "status": "completed",
                        "revision": 1
                    }
                ]
            },
            "lastTurn": {
                "turnId": "turn2",
                "terminal": "failed",
                "error": {"kind": "authRequired"}
            }
        });

        let mut history = View::new("task");
        history
            .finish_recorded_turn(&json!({"turnId": "turn1", "terminal": "cancelled"}))
            .unwrap();
        let history = history.with_snapshot(&body).unwrap();
        let page = history.page(None, 1).unwrap();

        assert_eq!(page.turns[0].id, "turn2");
        assert_eq!(page.turns[0].items[0].id, "b");
        assert_eq!(page.turns[0].status, TurnStatus::Failed);
        assert_eq!(page.next_cursor.as_deref(), Some("turn2"));
        let older = history.page(page.next_cursor.as_deref(), 1).unwrap();

        assert_eq!(older.turns[0].id, "turn1");
        assert_eq!(older.turns[0].status, TurnStatus::Interrupted);
        assert_eq!(older.turns[0].items[0].id, "a");
        assert!(older.next_cursor.is_none());
        assert!(history.page(Some("lost"), 1).is_err());
    }

    #[test]
    fn a_snapshot_reports_the_meter_even_without_any_history_items() {
        let body = json!({"history": {"mode": "snapshot", "snapshot": {"state": {
            "items": [], "contextUsage": {"usedTokens": 42, "windowTokens": 8192},
            "tokenUsage": {"totalTokens": 45000}
        }}}});

        let history = View::new("task").with_snapshot(&body).unwrap();
        let SessionEventKind::ContextReported { context } = history.context_event() else {
            panic!("expected the current context");
        };
        assert_eq!(context.used_tokens, 42);
        assert_eq!(context.window_tokens, 8192);
    }

    #[test]
    fn a_snapshot_preserves_an_active_turn_even_before_its_first_item() {
        let body = json!({
            "session": {"activeTurnId": "running"},
            "history": {"mode": "snapshot", "snapshot": {"state": {"items": []}}}
        });
        let history = View::new("task").with_snapshot(&body).unwrap();
        assert_eq!(history.turns[0].id, "running");
        assert_eq!(history.turns[0].status, TurnStatus::InProgress);
    }

    #[test]
    fn paged_recovery_preserves_earlier_turns_and_stops_at_the_read_cursor() {
        let mut view = View::new("task");
        let first = json!({
            "events": [
                {
                    "method": "item/completed",
                    "params": {
                        "sessionId": "session",
                        "viewCursor": "first",
                        "item": {
                            "itemId": "user",
                            "turnId": "a",
                            "kind": "userMessage",
                            "text": "start",
                            "status": "completed",
                            "revision": 1
                        }
                    }
                },
                {
                    "method": "turn/completed",
                    "params": {
                        "sessionId": "session",
                        "viewCursor": "second",
                        "turnId": "a",
                        "terminal": "cancelled"
                    }
                }
            ]
        });

        assert!(!view.replay_page("session", "head", &first).unwrap());
        let second = json!({
            "events": [
                {
                    "method": "turn/started",
                    "params": {"sessionId": "session", "viewCursor": "head", "turnId": "b"}
                },
                {
                    "method": "turn/completed",
                    "params": {
                        "sessionId": "session",
                        "viewCursor": "later",
                        "turnId": "b",
                        "terminal": "completed"
                    }
                }
            ]
        });

        assert!(view.replay_page("session", "head", &second).unwrap());
        let page = view.page(None, 1).unwrap();
        assert_eq!(page.turns[0].status, TurnStatus::InProgress);
        let old = view.page(page.next_cursor.as_deref(), 1).unwrap();
        assert_eq!(old.turns[0].status, TurnStatus::Interrupted);
        assert_eq!(old.turns[0].items[0].id, "user");
        assert!(view.replay_page("other", "head", &second).is_err());
    }
}
