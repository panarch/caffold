use super::{
    Active, ApiError, Calls, TaskRuntime, blocking, bots, busy, ended, internal, invalid,
    transcript,
};
use crate::task_store::{BotCall, TaskStore};
use futures_util::stream::{self, Stream};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tokio::sync::broadcast::error::RecvError;

fn project(mut row: BotCall, current: Option<&Active>) -> Value {
    let active = current.filter(|c| c.row.call_id == row.call_id && row.result.is_none());
    if row.result.is_none() && active.is_none() {
        row.result = Some("failed".into())
    }
    let mut value = json!(row);
    value["status"] = json!(active.map(Active::status));
    value
}

impl TaskRuntime {
    pub(in crate::app::tasks) async fn call_page(
        &self,
        bot: Option<String>,
        cursor: Option<String>,
        limit: usize,
    ) -> Result<Value, ApiError> {
        let limit = limit.clamp(1, 100);
        let before = cursor
            .as_deref()
            .map(|c| {
                let (at, id) = c
                    .split_once('/')
                    .ok_or_else(|| invalid("Invalid call cursor."))?;
                Ok::<_, ApiError>((
                    at.parse::<i64>()
                        .map_err(|_| invalid("Invalid call cursor."))?,
                    id.to_owned(),
                ))
            })
            .transpose()?;

        let store = self.task_store.clone();
        let slot = self.calls.active.lock().await;

        let mut rows = blocking(move || {
            store
                .read(|t| {
                    t.calls(
                        bot.as_deref(),
                        before.as_ref().map(|(ms, id)| (*ms, id.as_str())),
                        limit as i64 + 1,
                    )
                })
                .map_err(internal)
        })
        .await?;
        let more = rows.len() > limit;
        rows.truncate(limit);

        let next = rows
            .last()
            .filter(|_| more)
            .map(|row| format!("{}/{}", row.created_at, row.call_id));
        let calls = rows
            .into_iter()
            .map(|row| project(row, slot.as_ref()))
            .collect::<Vec<_>>();
        Ok(json!({"calls": calls, "nextCursor": next}))
    }

    pub(in crate::app::tasks) async fn call_detail(&self, id: String) -> Result<Value, ApiError> {
        let slot = self.calls.active.lock().await;
        let store = self.task_store.clone();
        let root = self.calls.root.clone();
        let (row, lines) = blocking(move || {
            let row = store
                .read(|t| t.call(&id))
                .map_err(internal)?
                .ok_or_else(ended)?;
            let lines = transcript::read(&root, &id)?;
            Ok((row, lines))
        })
        .await?;
        Ok(json!({"call": project(row, slot.as_ref()), "lines": lines}))
    }

    pub(in crate::app::tasks) async fn last_voice(&self, id: String) -> Result<Value, ApiError> {
        let store = self.task_store.clone();
        let bot = blocking(move || store.read(|t| t.managed_bot(&id)).map_err(internal))
            .await?
            .ok_or_else(ended)?;
        Ok(json!({
            "provider": bot.last_voice_provider,
            "model": bot.last_voice_model,
            "voice": bot.last_voice_name,
        }))
    }

    pub(in crate::app::tasks) async fn finished_calls(
        &self,
        from: i64,
        to: i64,
    ) -> Result<Vec<String>, ApiError> {
        let store = self.task_store.clone();
        let slot = self.calls.active.lock().await;
        let rows =
            blocking(move || store.read(|t| t.calls_between(from, to)).map_err(internal)).await?;
        let active = slot.as_ref().map(|c| &c.row.call_id);
        Ok(rows
            .into_iter()
            .map(|row| row.call_id)
            .filter(|id| Some(id) != active)
            .collect())
    }

    pub(in crate::app::tasks) async fn delete_call(&self, id: String) -> Result<(), ApiError> {
        self.delete_calls(vec![id], None).await
    }

    pub(in crate::app::tasks) async fn delete_calls(
        &self,
        ids: Vec<String>,
        day: Option<std::ops::Range<i64>>,
    ) -> Result<(), ApiError> {
        let store = self.task_store.clone();
        let root = self.calls.root.clone();
        let slot = self.calls.active.lock().await;
        if slot.as_ref().is_some_and(|c| ids.contains(&c.row.call_id)) {
            return Err(busy());
        }
        // Delete only the confirmed IDs, even if another call has since ended.
        blocking(move || {
            let mut files = StagedFiles::default();
            for id in &ids {
                let row = store
                    .read(|t| t.call(id))
                    .map_err(internal)?
                    .ok_or_else(ended)?;
                if day
                    .as_ref()
                    .is_some_and(|range| !range.contains(&row.created_at))
                {
                    return Err(invalid("The call is outside the selected day."));
                }
                files.stage(&root, id)?;
            }
            store
                .transaction(|t| {
                    for id in &ids {
                        t.delete_call(id)?;
                    }
                    Ok(())
                })
                .map_err(internal)?;
            files.remove()
        })
        .await?;
        self.calls.changed("history");
        Ok(())
    }
}

/// Restore staged files if the corresponding database mutation rolls back.
#[derive(Default)]
pub(in crate::app::tasks) struct StagedFiles {
    paths: Vec<(PathBuf, PathBuf)>,
}

impl StagedFiles {
    fn stage(&mut self, root: &Path, id: &str) -> Result<(), ApiError> {
        let path = transcript::path(root, id)?;
        let temp = path.with_extension("deleting");
        if path.try_exists().map_err(internal)? {
            bots::rename_without_replacing(&path, &temp).map_err(internal)?;
            self.paths.push((path, temp));
        }
        Ok(())
    }

    pub(in crate::app::tasks) fn remove(mut self) -> Result<(), ApiError> {
        let mut result = Ok(());
        for (_, path) in self.paths.drain(..) {
            if let Err(e) = fs::remove_file(path) {
                result = Err(internal(e))
            }
        }
        result
    }
}

impl Drop for StagedFiles {
    fn drop(&mut self) {
        for (path, temp) in self.paths.drain(..) {
            let _ = bots::rename_without_replacing(&temp, &path);
        }
    }
}

impl Calls {
    /// A restart can skip both Drop and remove. Only the committed row decides
    /// whether a staged transcript still belongs to a call.
    pub(in crate::app::tasks) fn recover_removals(
        store: &TaskStore,
        root: &Path,
    ) -> anyhow::Result<()> {
        if !bots::directory_exists(root)? {
            return Ok(());
        }

        for entry in fs::read_dir(root)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".deleting")) else {
                continue;
            };
            if bots::check_id(id).is_err() || !entry.file_type()?.is_file() {
                continue;
            }

            let staged = entry.path();
            if store.read(|t| t.call(id))?.is_some() {
                bots::rename_without_replacing(&staged, &staged.with_extension("jsonl"))?;
            } else {
                fs::remove_file(staged)?;
            }
        }
        Ok(())
    }

    pub(in crate::app::tasks) fn stage_bot_files(
        &self,
        store: &TaskStore,
        bot: &str,
    ) -> Result<StagedFiles, ApiError> {
        let mut files = StagedFiles::default();
        for row in store
            .read(|t| t.calls(Some(bot), None, i64::MAX))
            .map_err(internal)?
        {
            files.stage(&self.root, &row.call_id)?
        }
        Ok(files)
    }

    pub(in crate::app::tasks) fn history_changed(&self) {
        self.changed("history")
    }

    pub(in crate::app::tasks) async fn subscribe(
        &self,
        id: Option<String>,
    ) -> impl Stream<Item = Value> + Send + use<> {
        let slot = self.active.lock().await;
        let events = self.updates.subscribe();
        let mut first = json!({"type": "snapshot", "active": slot.as_ref().map(Active::view)});
        if let Some(call) = slot
            .as_ref()
            .filter(|c| Some(&c.row.call_id) == id.as_ref())
        {
            let root = self.root.clone();
            let call_id = call.row.call_id.clone();
            if let Ok(lines) = blocking(move || transcript::read(&root, &call_id)).await {
                first["lines"] = json!(lines);
                first["callId"] = json!(id)
            }
        }

        stream::unfold(
            (Some(first), events, id),
            |(first, mut events, id)| async move {
                let next = if let Some(first) = first {
                    first
                } else {
                    loop {
                        match events.recv().await {
                            Ok(v)
                                if v["type"] == "line" && v["callId"].as_str() != id.as_deref() =>
                            {
                                continue;
                            }
                            Ok(v) => break v,
                            Err(RecvError::Lagged(_)) => return None,
                            Err(RecvError::Closed) => return None,
                        }
                    }
                };
                Some((next, (None, events, id)))
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::example_call;
    use super::*;

    #[test]
    fn deletion_and_recovery_leave_conflicting_files_intact() {
        let root = tempfile::tempdir().unwrap();
        let store = TaskStore::memory().unwrap();
        let row = example_call();
        store.transaction(|t| t.insert_call(&row)).unwrap();

        let file = transcript::path(root.path(), &row.call_id).unwrap();
        let staged = file.with_extension("deleting");
        fs::write(&file, "original").unwrap();
        fs::write(&staged, "other").unwrap();

        let mut files = StagedFiles::default();
        assert!(files.stage(root.path(), &row.call_id).is_err());
        assert!(Calls::recover_removals(&store, root.path()).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "original");
        assert_eq!(fs::read_to_string(staged).unwrap(), "other");
    }

    #[test]
    fn interrupted_deletions_recover_only_transcripts_with_a_committed_call() {
        let temp = tempfile::tempdir().unwrap();
        let db = temp.path().join("test.redb");
        let root = temp.path().join("call-transcripts");
        let store = TaskStore::redb(&db).unwrap();
        Calls::recover_removals(&store, &root).unwrap();
        fs::create_dir(&root).unwrap();

        let kept = example_call();
        let deleted = example_call();
        let mut files = StagedFiles::default();
        for row in [&kept, &deleted] {
            store.transaction(|t| t.insert_call(row)).unwrap();
            let path = transcript::path(&root, &row.call_id).unwrap();
            fs::write(path, &row.call_id).unwrap();
            files.stage(&root, &row.call_id).unwrap();
        }
        store
            .transaction(|t| t.delete_call(&deleted.call_id))
            .unwrap();

        // Leave the files exactly where a stopped process left them.
        files.paths.clear();
        drop(store);

        let unrelated = root.join("unrelated.deleting");
        fs::write(&unrelated, "keep").unwrap();
        let store = TaskStore::redb(&db).unwrap();
        for _ in 0..2 {
            Calls::recover_removals(&store, &root).unwrap();
        }

        let restored = transcript::path(&root, &kept.call_id).unwrap();
        assert_eq!(fs::read_to_string(&restored).unwrap(), kept.call_id);
        assert!(!restored.with_extension("deleting").exists());

        let removed = transcript::path(&root, &deleted.call_id).unwrap();
        assert!(!removed.exists());
        assert!(!removed.with_extension("deleting").exists());
        assert!(unrelated.exists());
    }
}
