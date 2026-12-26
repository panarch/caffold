//! One JSONL per connected call. Updates become visible as complete lines, including during speech.
use super::{ApiError, driver::Event, internal};
use crate::{app::voice::keys::secure_directory, task_store::BotCall};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    time::Instant,
};
use tempfile::NamedTempFile;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Speaker {
    Bot,
    User,
}

pub(super) struct Fragment {
    speaker: Speaker,
    id: Option<String>,
    text: String,
    replace: bool,
}

impl Fragment {
    pub(super) fn is_bot_reply(&self) -> bool {
        self.speaker == Speaker::Bot && !self.text.trim().is_empty()
    }

    pub(super) fn delta(speaker: Speaker, value: &Value, id: Option<&str>) -> Event {
        Self::event(speaker, value, id, false)
    }

    pub(super) fn replace(speaker: Speaker, value: &Value, id: Option<&str>) -> Event {
        Self::event(speaker, value, id, true)
    }

    fn event(speaker: Speaker, value: &Value, id: Option<&str>, replace: bool) -> Event {
        let Some(text) = value.as_str().filter(|s| !s.is_empty()) else {
            return Event::Other;
        };
        Event::Speech(Self {
            speaker,
            id: id.map(str::to_string),
            text: text.into(),
            replace,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Line {
    pub(super) speaker: Speaker,
    pub(super) offset_ms: u128,
    pub(super) text: String,
}

pub(super) struct Transcript {
    path: PathBuf,
    started: Instant,
    bytes: Vec<u8>,
    offsets: Vec<usize>,
    ids: HashMap<(Speaker, String), usize>,
    last: Option<Speaker>,
}

pub(super) fn path(root: &Path, id: &str) -> Result<PathBuf, ApiError> {
    let uuid = Uuid::parse_str(id).map_err(internal)?;
    let path = root.join(format!("{uuid}.jsonl"));
    for (p, dir) in [(root, true), (path.as_path(), false)] {
        match p.symlink_metadata() {
            Ok(m) if (dir && m.is_dir()) || (!dir && m.is_file()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            _ => return Err(internal("Invalid call transcript path.")),
        }
    }
    Ok(path)
}

pub(super) fn read(root: &Path, id: &str) -> Result<Vec<Line>, ApiError> {
    match fs::read_to_string(path(root, id)?) {
        Ok(s) => s
            .lines()
            .skip(1)
            .map(|s| serde_json::from_str(s).map_err(internal))
            .collect(),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(internal(e)),
    }
}

impl Transcript {
    pub(super) fn create(
        root: &Path,
        call: &BotCall,
        name: &str,
        at: i64,
    ) -> Result<Self, ApiError> {
        secure_directory(root).map_err(internal)?;
        let path = path(root, &call.call_id)?;
        let meta = json!({
            "type": "meta",
            "callId": call.call_id,
            "botId": call.bot_id,
            "botName": name,
            "startedAt": at,
            "voiceProvider": call.voice_provider,
            "voiceModel": call.voice_model,
            "voiceName": call.voice_name,
        });

        let mut bytes = meta.to_string().into_bytes();
        bytes.push(b'\n');
        let stream = Self {
            path,
            bytes,
            started: Instant::now(),
            offsets: vec![],
            ids: HashMap::new(),
            last: None,
        };
        stream.persist()?;
        Ok(stream)
    }

    fn persist(&self) -> Result<(), ApiError> {
        let root = self.path.parent().expect("transcript directory");
        if !root.symlink_metadata().map_err(internal)?.is_dir() {
            return Err(internal("Invalid transcript directory."));
        }

        let mut file = NamedTempFile::new_in(root).map_err(internal)?;
        file.write_all(&self.bytes).map_err(internal)?;
        file.persist(&self.path).map_err(internal)?;
        Ok(())
    }

    pub(super) fn update(&mut self, part: Fragment) -> Result<Value, ApiError> {
        let speaker = part.speaker;
        let known = match part.id {
            Some(id) => Some(*self.ids.entry((speaker, id)).or_insert(self.offsets.len())),
            None if self.last == Some(speaker) => self.offsets.len().checked_sub(1),
            None => None,
        };

        let index = known.unwrap_or(self.offsets.len());
        let mut line = if index == self.offsets.len() {
            self.offsets.push(self.bytes.len());
            self.last = Some(speaker);
            Line {
                speaker,
                offset_ms: self.started.elapsed().as_millis(),
                text: String::new(),
            }
        } else {
            let end = self
                .offsets
                .get(index + 1)
                .copied()
                .unwrap_or(self.bytes.len());
            serde_json::from_slice(&self.bytes[self.offsets[index]..end]).map_err(internal)?
        };
        if part.replace {
            line.text = part.text
        } else {
            line.text.push_str(&part.text)
        }
        let start = self.offsets[index];
        let end = self
            .offsets
            .get(index + 1)
            .copied()
            .unwrap_or(self.bytes.len());
        let mut encoded = serde_json::to_vec(&line).map_err(internal)?;
        encoded.push(b'\n');
        for off in &mut self.offsets[index + 1..] {
            *off = *off - (end - start) + encoded.len()
        }
        self.bytes.splice(start..end, encoded);
        self.persist()?;
        let mut event = serde_json::to_value(line).map_err(internal)?;
        event["index"] = json!(index);
        Ok(event)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{driver, tests::example_call, transcript};
    use super::*;
    #[test]
    fn speech_is_readable_after_the_first_fragment_and_revisions_keep_the_original_offset() {
        use transcript::{Fragment, Speaker};
        let dir = tempfile::tempdir().unwrap();
        let row = example_call();
        let mut file = Transcript::create(dir.path(), &row, "Bot", 20).unwrap();
        let mut append = |event| {
            let driver::Event::Speech(part) = event else {
                panic!()
            };
            file.update(part).unwrap()
        };
        let first = append(Fragment::delta(Speaker::User, &json!("Please"), Some("u")));
        assert_eq!(first["index"], 0);
        assert_eq!(transcript::read(dir.path(), &row.call_id).unwrap().len(), 1);
        append(Fragment::delta(Speaker::Bot, &json!("Yes"), Some("b")));
        let updated = append(Fragment::replace(
            Speaker::User,
            &json!("Please check\nthe task"),
            Some("u"),
        ));
        assert_eq!(updated["index"], 0);
        assert_eq!(updated["offsetMs"], first["offsetMs"]);
        append(Fragment::delta(Speaker::Bot, &json!("!"), Some("b")));
        for (speaker, text) in [
            (Speaker::User, "I"),
            (Speaker::User, " think"),
            (Speaker::Bot, "OK"),
            (Speaker::User, " so"),
        ] {
            append(Fragment::delta(speaker, &json!(text), None));
        }
        let lines = json!(transcript::read(dir.path(), &row.call_id).unwrap());
        assert_eq!(lines.as_array().unwrap().len(), 5);
        assert_eq!(lines[0]["text"], "Please check\nthe task");
        assert_eq!(lines[1]["text"], "Yes!");
        assert_eq!(lines[2]["text"], "I think");
        assert_eq!(lines[4]["text"], " so");
        let contents =
            fs::read_to_string(transcript::path(dir.path(), &row.call_id).unwrap()).unwrap();
        assert_eq!(contents.lines().count(), 6);
        assert!(!contents.contains("index"));
        assert_eq!(
            serde_json::from_str::<Value>(contents.lines().next().unwrap()).unwrap()["botName"],
            "Bot"
        );
    }
}
