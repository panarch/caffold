//! Append-only security history. A cursor is a position in the numbered files,
//! so adding a line while a user reads older events never shifts their page.
use std::{
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::PathBuf,
};

use chrono::{DateTime, SecondsFormat};
use serde::Serialize;

use super::Issuer;

const LINES: u64 = 10_000;
const FILES: usize = 10;
const PAGE: usize = 50;

pub(super) enum Event<'a> {
    Issued(&'a Issuer),
    Registered(&'a str, &'a Issuer),
    PairingFailed,
    AuthenticationFailed,
    Revoked(&'a str, &'a str),
    Expired(&'a str),
}

impl Event<'_> {
    fn message(self) -> String {
        match self {
            Self::Issued(by) => format!("Pairing key issued by {}", by.label()),
            Self::Registered(id, by) => format!("Device registered {id} via {}", by.label()),
            Self::PairingFailed => "Pairing failed".into(),
            Self::AuthenticationFailed => "Authentication failed".into(),
            Self::Revoked(id, by) => format!("Device revoked {id} by {by}"),
            Self::Expired(id) => format!("Device expired {id}"),
        }
    }
}

#[derive(Serialize)]
pub(super) struct History {
    lines: Vec<String>,
    before: Option<u64>,
}

pub(super) struct Audit {
    directory: PathBuf,
    files: Vec<u64>,
    count: u64,
}

impl Audit {
    pub(super) fn open(directory: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&directory)?;
        if !directory.symlink_metadata()?.is_dir() {
            return Err(io::Error::other("Expected a device history directory"));
        }

        let mut files = Vec::new();
        for entry in fs::read_dir(&directory)? {
            let entry = entry?;
            let name = entry.file_name();
            if let Some(number) = name.to_str().and_then(|s| s.strip_suffix(".log"))
                && number.len() == 8
                && number.bytes().all(|b| b.is_ascii_digit())
                && entry.file_type()?.is_file()
            {
                files.push(number.parse().expect("eight digits"));
            }
        }
        files.sort_unstable();

        let count = match files.last() {
            Some(last) => read_log(directory.join(format!("{last:08}.log")))?
                .lines()
                .count() as u64,
            None => 0,
        };

        Ok(Self {
            directory,
            files,
            count,
        })
    }

    pub(super) fn record(&mut self, now: i64, event: Event<'_>) {
        let time = DateTime::from_timestamp(now, 0)
            .expect("server clock")
            .to_rfc3339_opts(SecondsFormat::Secs, true);

        if let Err(error) = self.append(&format!("{time}  {}\n", event.message())) {
            tracing::error!(%error, "Could not write device history");
        }
    }

    fn append(&mut self, line: &str) -> io::Result<()> {
        let start = self.files.is_empty() || self.count >= LINES;
        let number = self.files.last().copied().unwrap_or_default() + u64::from(start);

        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(self.directory.join(format!("{number:08}.log")))?;
        file.write_all(line.as_bytes())?;

        if start {
            self.files.push(number);
            self.count = 0;
        }
        self.count += 1;

        while self.files.len() > FILES {
            fs::remove_file(self.directory.join(format!("{:08}.log", self.files[0])))?;
            self.files.remove(0);
        }

        Ok(())
    }

    pub(super) fn history(&self, before: Option<u64>) -> io::Result<History> {
        let mut lines = Vec::new();
        let mut cursor = None;

        for &number in self.files.iter().rev() {
            let base = number * LINES;
            if before.is_some_and(|end| end <= base) {
                continue;
            }

            let text = read_log(self.directory.join(format!("{number:08}.log")))?;
            let end = before.map_or(LINES, |n| (n - base).min(LINES));
            let page: Vec<_> = text.lines().take(end as usize).collect();

            for (index, line) in page.into_iter().enumerate().rev() {
                if lines.len() == PAGE {
                    return Ok(History {
                        lines,
                        before: cursor,
                    });
                }

                cursor = Some(base + index as u64);
                lines.push(line.to_owned());
            }
        }

        Ok(History {
            lines,
            before: None,
        })
    }
}

fn read_log(path: PathBuf) -> io::Result<String> {
    let mut text = String::new();
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)?
        .read_to_string(&mut text)?;
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn does_not_follow_links_in_the_history_directory_or_its_files() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("alias");
        symlink(dir.path(), &link).unwrap();
        assert!(Audit::open(link).is_err());

        let mut audit = Audit::open(dir.path().into()).unwrap();
        audit.record(0, Event::PairingFailed);
        let path = dir.path().join("00000001.log");
        fs::rename(&path, dir.path().join("other")).unwrap();
        symlink("other", &path).unwrap();

        assert!(audit.history(None).is_err());
        assert!(audit.append("event").is_err());
    }

    #[test]
    fn rolls_over_across_restarts_and_pages_without_touching_unrelated_files() {
        let dir = tempfile::tempdir().unwrap();
        for number in 1..=10 {
            fs::write(
                dir.path().join(format!("{number:08}.log")),
                "old\n".repeat(10_000),
            )
            .unwrap();
        }
        fs::write(dir.path().join("other.log"), "leave").unwrap();

        let mut audit = Audit::open(dir.path().into()).unwrap();
        audit.record(0, Event::PairingFailed);
        assert_eq!(audit.files.len(), 10);

        let retained: usize = audit
            .files
            .iter()
            .map(|n| {
                fs::read_to_string(dir.path().join(format!("{n:08}.log")))
                    .unwrap()
                    .lines()
                    .count()
            })
            .sum();
        assert_eq!(retained, 90_001);
        assert!(!dir.path().join("00000001.log").exists());
        assert!(dir.path().join("other.log").exists());

        let first = audit.history(None).unwrap();
        assert_eq!(first.lines[0], "1970-01-01T00:00:00Z  Pairing failed");
        assert_eq!(first.lines.len(), 50);

        audit.record(1, Event::AuthenticationFailed);
        let second = audit.history(first.before).unwrap();
        assert_eq!(second.before, first.before.map(|n| n - 50));
        assert_eq!(Audit::open(dir.path().into()).unwrap().count, 2);
    }
}
