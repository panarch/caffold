//! The exact native session created for one Task, without conversation data.

use crate::agent::http_mcp::valid_binding;
use crate::agent::{AgentError, TurnOptions};
use serde::{Deserialize, Serialize};
use std::{
    fmt::Display,
    fs,
    io::{ErrorKind, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Clone)]
pub(super) struct Bindings {
    directory: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Binding {
    pub(super) version: u32,
    pub(super) task_id: String,
    pub(super) native_id: String,
    pub(super) cwd: String,
    pub(super) mcp_binding: String,
    pub(super) settings: TurnOptions,
    pub(super) first_attempted: bool,
    pub(super) log: PathBuf,
    pub(super) endpoint: String,
    #[serde(default)]
    pub(super) tools_digest: String,
    // Kept for v1 compatibility. Only an in-progress deletion relies on
    // this snapshot because device numbers can change across mounts.
    pub(super) directory: (u64, u64),
    pub(super) erasing: bool,
}

// Muse 1.4.28 reads its initial workspace when loading the session MCP
// configuration, even after a confirmed change of runtime roots. Keep only
// a deleted workspace's path available for the duration of that RPC.
pub(super) struct ResumeDirectory(PathBuf);

impl Drop for ResumeDirectory {
    fn drop(&mut self) {
        // An existing or populated directory must never be removed.
        if let Err(error) = fs::remove_dir(&self.0) {
            tracing::warn!(%error, "Could not release the temporary Muse directory");
        }
    }
}

impl Bindings {
    pub(super) fn new(directory: PathBuf) -> Self {
        Self { directory }
    }

    pub(super) fn workspace_roots(&self, root: PathBuf) -> Vec<PathBuf> {
        let previews = self.directory.with_file_name("previews");
        let mut roots = vec![root];
        if previews.symlink_metadata().is_ok_and(|m| m.is_dir()) && roots[0] != previews {
            roots.push(previews);
        }
        roots
    }

    pub(super) fn resume_directory(
        &self,
        original: &Path,
        current: &Path,
    ) -> Result<Option<ResumeDirectory>, AgentError> {
        if original == current || original.try_exists().map_err(binding_error)? {
            return Ok(None);
        }

        let data = self
            .directory
            .parent()
            .ok_or_else(|| binding_error("Missing data root"))?
            .canonicalize()
            .map_err(binding_error)?;
        let workspaces = data.join("workspaces");

        let valid_id = |path: &Path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|id| {
                    Uuid::parse_str(id)
                        .is_ok_and(|uuid| uuid.get_version_num() == 7 && uuid.to_string() == id)
                })
        };

        if current.parent() != Some(workspaces.as_path())
            || original.parent() != Some(workspaces.as_path())
            || !valid_id(current)
            || !valid_id(original)
            || !workspaces
                .symlink_metadata()
                .is_ok_and(|info| info.is_dir())
        {
            return Ok(None);
        }

        match fs::create_dir(original) {
            Ok(()) => Ok(Some(ResumeDirectory(original.to_owned()))),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok(None),
            Err(e) => Err(binding_error(e)),
        }
    }

    pub(super) fn read(&self, task: &str) -> Result<Option<Binding>, AgentError> {
        self.check_directory()?;
        let mut file = match fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.path(task)?)
        {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(binding_error(e)),
        };

        if !file.metadata().map_err(binding_error)?.is_file() {
            return Err(binding_error("binding is not a regular file"));
        }

        let mut bytes = Vec::new();
        Read::by_ref(&mut file)
            .take(65537)
            .read_to_end(&mut bytes)
            .map_err(binding_error)?;
        if bytes.len() > 65536 {
            return Err(binding_error("binding is too large"));
        }

        let binding: Binding = serde_json::from_slice(&bytes).map_err(binding_error)?;
        binding.validate(task)?;
        Ok(Some(binding))
    }

    pub(super) fn write(&self, binding: &Binding) -> Result<(), AgentError> {
        binding.validate(&binding.task_id)?;
        fs::create_dir_all(&self.directory).map_err(binding_error)?;
        self.check_directory()?;

        let path = self.path(&binding.task_id)?;
        let temporary = self
            .directory
            .join(format!(".{}.{}.tmp", binding.task_id, Uuid::new_v4()));

        let result = (|| {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&temporary)
                .map_err(binding_error)?;
            file.write_all(&serde_json::to_vec(binding).map_err(binding_error)?)
                .map_err(binding_error)?;
            file.sync_all().map_err(binding_error)?;
            fs::rename(&temporary, &path).map_err(binding_error)?;
            fs::File::open(&self.directory)
                .and_then(|dir| dir.sync_all())
                .map_err(binding_error)
        })();

        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result
    }

    pub(super) fn remove(&self, task: &str) -> Result<(), AgentError> {
        self.check_directory()?;
        match fs::remove_file(self.path(task)?) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(binding_error(e)),
        }
    }

    fn path(&self, task: &str) -> Result<PathBuf, AgentError> {
        validate_session(task)?;
        Ok(self.directory.join(format!("{task}.json")))
    }

    fn check_directory(&self) -> Result<(), AgentError> {
        match fs::symlink_metadata(&self.directory) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => Ok(()),
            Ok(_) => Err(binding_error(
                "binding directory is not a regular directory",
            )),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
            Err(error) => Err(binding_error(error)),
        }
    }
}

impl Binding {
    pub(super) fn validate(&self, task: &str) -> Result<(), AgentError> {
        validate_session(task)?;
        validate_session(&self.native_id)?;
        if self.version != 1
            || self.task_id != task
            || !Path::new(&self.cwd).is_absolute()
            || !self.log.is_absolute()
            || !valid_binding(&self.mcp_binding)
        {
            return Err(AgentError::Failed(
                "invalid Task/native binding".to_string(),
            ));
        }

        Ok(())
    }
}

fn binding_error(e: impl Display) -> AgentError {
    AgentError::Failed(e.to_string())
}

pub(super) fn validate_session(value: &str) -> Result<(), AgentError> {
    if Uuid::parse_str(value).is_ok_and(|id| id.to_string() == value) {
        Ok(())
    } else {
        Err(AgentError::Failed(
            "Muse session ID must be a canonical UUID.".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::os::unix::fs::{PermissionsExt, symlink};

    #[test]
    fn resume_only_borrows_a_deleted_workspace() {
        let home = tempfile::tempdir().unwrap();
        let data = home.path().canonicalize().unwrap();
        let store = Bindings::new(data.join("muse-bindings"));
        let next = data.join("workspaces").join(Uuid::now_v7().to_string());
        fs::create_dir_all(&next).unwrap();

        let root = data.join("workspaces").join(Uuid::now_v7().to_string());
        let held = store.resume_directory(&root, &next).unwrap().unwrap();
        assert!(root.is_dir());
        drop(held);
        assert!(!root.exists());

        fs::create_dir(&root).unwrap();
        assert!(store.resume_directory(&root, &next).unwrap().is_none());
        assert!(root.is_dir());

        fs::create_dir(data.join("bots")).unwrap();
        let legacy = data.join("bots").join(Uuid::now_v7().to_string());
        assert!(store.resume_directory(&legacy, &next).unwrap().is_none());
        assert!(!legacy.exists());
        let invalid = data.join("workspaces/not-an-id");
        assert!(store.resume_directory(&invalid, &next).unwrap().is_none());
        fs::rename(data.join("workspaces"), data.join("elsewhere")).unwrap();
        symlink(data.join("elsewhere"), data.join("workspaces")).unwrap();
        let link = data.join("workspaces").join(Uuid::now_v7().to_string());
        assert!(store.resume_directory(&link, &next).unwrap().is_none());
        assert!(!link.exists());
    }

    #[test]
    fn bindings_are_private_and_can_only_be_restored_for_their_original_task() {
        let home = tempfile::tempdir().unwrap();
        let store = Bindings::new(home.path().join("bindings"));
        let id = Uuid::now_v7().to_string();

        assert!(store.read("../other").is_err());
        assert!(store.read(&id).unwrap().is_none());

        let mut b = Binding {
            version: 1,
            task_id: id.clone(),
            native_id: Uuid::now_v7().to_string(),
            cwd: home.path().display().to_string(),
            settings: TurnOptions::default(),
            mcp_binding: format!("p1.{}", "a".repeat(64)),
            first_attempted: true,
            log: home.path().join("session.jsonl"),
            endpoint: "http://localhost".into(),
            tools_digest: String::new(),
            directory: (1, 2),
            erasing: false,
        };
        store.write(&b).unwrap();

        let path = store.path(&id).unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );

        assert_eq!(store.read(&id).unwrap().unwrap().native_id, b.native_id);

        let other = Uuid::now_v7().to_string();
        let other_path = store.path(&other).unwrap();
        fs::copy(&path, &other_path).unwrap();
        assert!(store.read(&other).is_err());
        fs::remove_file(&other_path).unwrap();
        symlink(&path, &other_path).unwrap();

        assert!(store.read(&other).is_err());

        b.mcp_binding.clear();
        assert!(store.write(&b).is_err());
        b.mcp_binding = format!("p1.{}", "f".repeat(64));
        b.native_id = "other".into();

        assert!(store.write(&b).is_err());

        store.remove(&id).unwrap();
        assert!(store.read(&id).unwrap().is_none());
        store.remove(&id).unwrap();
    }
}
