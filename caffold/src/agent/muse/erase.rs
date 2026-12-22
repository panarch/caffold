//! MSP 1.4 has no session/delete. Quarantine exactly one released session
//! under its native lock. Keep its directory identity until the Task row is gone.

use super::{AgentError, Binding, MuseClient, Result, failed};
use std::io::ErrorKind;
use std::{
    fs::{self, File},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

impl MuseClient {
    pub(crate) async fn erase_contents(&self, task: &str) -> Result<()> {
        let mut b = self.binding(task)?;
        let c = self.connection().await?;
        let (dir, parked) = paths(&c.home, &b)?;

        // A retry must use the directory recorded when deletion started.
        if !b.erasing && occupied(&dir)? {
            b.directory = directory_id(&dir)?;
        }
        self.close_conversation(task).await?;

        let mut held = None;
        if occupied(&dir)? {
            if occupied(&parked)? {
                return Err(invalid());
            }

            let lock = exclusive_lock(&dir, &b)?;
            let session = c.read(&b, false).await?;
            if session["session"]["status"] != "notLoaded" {
                return Err(invalid());
            }

            // Check ownership after waiting for Muse, before marking the
            // Task as deleting, and again before moving the directory.
            if !b.erasing {
                verify_lock(&dir, &b, &lock)?;
                b.erasing = true;
                self.bindings()?.write(&b)?;
            }
            verify_lock(&dir, &b, &lock)?;
            fs::rename(&dir, &parked).map_err(failed)?;
            held = Some(lock);
        }

        remove_parked(&parked, &b)?;
        drop(held);
        if occupied(&dir)? || occupied(&parked)? {
            return Err(invalid());
        }

        match c.read(&b, false).await {
            Err(AgentError::ConversationGone(_)) => Ok(()),
            Err(e) => Err(e),
            Ok(_) => Err(invalid()),
        }
    }

    pub(crate) async fn forget_erased_binding(&self, task: &str) -> Result<()> {
        if let Some(b) = self.bindings()?.read(task)? {
            if occupied(&b.log)? {
                return Err(invalid());
            }

            self.tools()?.bindings.release(&b.mcp_binding);
            self.bindings()?.remove(task)?;
        }
        Ok(())
    }

    pub(crate) async fn erase(&self, task: &str) -> Result<()> {
        self.erase_contents(task).await?;
        self.forget_erased_binding(task).await
    }
}

fn invalid() -> AgentError {
    AgentError::Held("Muse session files changed. No further files were removed.".into())
}

pub(super) fn directory_id(dir: &Path) -> Result<(u64, u64)> {
    let meta = dir.symlink_metadata().map_err(failed)?;
    if !meta.is_dir() || dir.canonicalize().map_err(failed)? != dir {
        return Err(invalid());
    }

    Ok((meta.dev(), meta.ino()))
}

fn paths(home: &Path, b: &Binding) -> Result<(PathBuf, PathBuf)> {
    let root = home.join("sessions");
    let dir = b.log.parent().ok_or_else(invalid)?;
    let relative = dir.strip_prefix(&root).map_err(|_| invalid())?;
    let parts: Vec<_> = relative.iter().collect();
    if parts.len() != 4
        || parts[3] != b.native_id.as_str()
        || b.log != dir.join("session.jsonl")
        || !parts[..3]
            .iter()
            .zip([4, 2, 2])
            .all(|(s, len)| s.len() == len && s.as_encoded_bytes().iter().all(u8::is_ascii_digit))
    {
        return Err(invalid());
    }

    let parent = dir.parent().ok_or_else(invalid)?;
    if parent.try_exists().map_err(failed)? {
        directory_id(parent)?;
    }

    Ok((
        dir.into(),
        parent.join(format!(".caffold-erasing-{}", b.task_id)),
    ))
}

// A dangling link is an occupied path, and a permission failure is not
// evidence of absence. Never follow the final component when testing either.
fn occupied(path: &Path) -> Result<bool> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(failed(error)),
    }
}

fn exclusive_lock(dir: &Path, b: &Binding) -> Result<File> {
    if directory_id(dir)? != b.directory {
        return Err(invalid());
    }

    let lock = File::options()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(dir.join(".session.lock"))
        .map_err(failed)?;
    if !lock.metadata().map_err(failed)?.is_file() {
        return Err(invalid());
    }

    lock.try_lock()
        .map_err(|_| AgentError::Held("Muse is still writing this session.".into()))?;
    Ok(lock)
}

fn verify_lock(dir: &Path, b: &Binding, lock: &File) -> Result<()> {
    let found = dir
        .join(".session.lock")
        .symlink_metadata()
        .map_err(failed)?;
    let held = lock.metadata().map_err(failed)?;
    if directory_id(dir)? != b.directory
        || !found.is_file()
        || (found.dev(), found.ino()) != (held.dev(), held.ino())
        || !dir
            .join("session.jsonl")
            .symlink_metadata()
            .map_err(failed)?
            .is_file()
    {
        return Err(invalid());
    }

    Ok(())
}

// Only the native session directory already identified before the rename
// can be finished after a crash. Its lock file may already have been removed.
fn remove_parked(parked: &Path, b: &Binding) -> Result<()> {
    if occupied(parked)? {
        if !b.erasing || directory_id(parked)? != b.directory {
            return Err(invalid());
        }
        fs::remove_dir_all(parked).map_err(failed)?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::agent::muse::command_id;
    use std::os::unix::fs::symlink;

    #[test]
    fn only_a_released_session_with_the_original_directory_and_lock_can_move() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path().canonicalize().unwrap();
        let id = command_id();
        let dir = home.join("sessions/2026/12/12").join(&id);
        fs::create_dir_all(&dir).unwrap();
        let log = dir.join("session.jsonl");
        fs::write(&log, "history").unwrap();

        let lock_path = dir.join(".session.lock");
        let writer = File::create(&lock_path).unwrap();
        let mut b = Binding {
            task_id: id.clone(),
            native_id: id,
            cwd: home.display().to_string(),
            settings: Default::default(),
            first_attempted: true,
            version: 1,
            endpoint: "http://localhost".into(),
            tools_digest: String::new(),
            mcp_binding: format!("p1.{}", "a".repeat(64)),
            log: log.clone(),
            directory: directory_id(&dir).unwrap(),
            erasing: false,
        };

        let (expected, parked) = paths(&home, &b).unwrap();
        assert_eq!(expected, dir);
        assert!(paths(&home.join("other"), &b).is_err());

        writer.lock().unwrap();
        assert!(matches!(exclusive_lock(&dir, &b), Err(AgentError::Held(_))));
        assert_eq!(fs::read_to_string(&log).unwrap(), "history");
        // Closing alone keeps the lock while a child process another test
        // started still holds a copy of the descriptor.
        writer.unlock().unwrap();
        drop(writer);

        let lock = exclusive_lock(&dir, &b).unwrap();
        verify_lock(&dir, &b, &lock).unwrap();
        fs::rename(&lock_path, dir.join("previous")).unwrap();
        File::create(&lock_path).unwrap();
        assert!(verify_lock(&dir, &b, &lock).is_err());
        drop(lock);

        let sibling = home.join("other-session");
        fs::rename(&dir, &sibling).unwrap();
        symlink(&sibling, &dir).unwrap();
        assert!(exclusive_lock(&dir, &b).is_err());

        fs::remove_file(&dir).unwrap();
        fs::create_dir(&dir).unwrap();
        File::create(&lock_path).unwrap();

        assert!(exclusive_lock(&dir, &b).is_err());

        fs::rename(&dir, &parked).unwrap();
        b.erasing = true;
        assert!(remove_parked(&parked, &b).is_err());
        assert!(parked.join(".session.lock").exists());
        fs::rename(&parked, &dir).unwrap();

        fs::rename(&sibling, &parked).unwrap();
        b.erasing = false;
        assert!(remove_parked(&parked, &b).is_err());

        b.erasing = true;
        fs::remove_file(parked.join(".session.lock")).unwrap();
        symlink(&dir, parked.join("external")).unwrap();
        remove_parked(&parked, &b).unwrap();

        assert!(!parked.exists());
        assert!(lock_path.exists());

        remove_parked(&parked, &b).unwrap();
        assert!(lock_path.exists());
    }
}
