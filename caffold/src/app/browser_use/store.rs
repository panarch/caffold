use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use uuid::Uuid;

use super::{ApiError, bad, busy, failure};
use crate::agent::browser_tools::ProfileInput;

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Settings {
    pub profiles: Vec<Profile>,
    pub extra_rules: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Profile {
    pub id: String,
    pub name: String,
    pub purpose: String,
}

pub(super) struct Store {
    pub root: PathBuf,
}

impl Store {
    pub fn read(&self) -> Result<Settings, ApiError> {
        if !real_directory(&self.root)? {
            return Ok(Settings::default());
        }

        let path = self.root.join("settings.json");
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() => {
                serde_json::from_reader(fs::File::open(path).map_err(failure)?).map_err(failure)
            }
            Ok(_) => Err(bad("Unexpected entry in browser storage.")),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Settings::default()),
            Err(e) => Err(failure(e)),
        }
    }

    pub fn save(&self, input: ProfileInput) -> Result<Profile, ApiError> {
        private_directory(&self.root)?;
        private_directory(&self.root.join("profiles"))?;
        let mut settings = self.read()?;

        let name = input.name.trim();
        let purpose = input.purpose.trim();
        if name.is_empty() || name.len() > 256 || purpose.len() > 2048 {
            return Err(bad(
                "Supply a name of up to 256 bytes and a purpose of up to 2048 bytes.",
            ));
        }

        if let Some(other) = settings.profiles.iter().find(|p| p.name == name)
            && Some(&other.id) != input.profile_id.as_ref()
        {
            if input.profile_id.is_none() && other.purpose == purpose {
                return Ok(other.clone());
            }
            return Err(busy("A different profile already uses this name."));
        }

        let profile = if let Some(id) = input.profile_id {
            let profile = settings
                .profiles
                .iter_mut()
                .find(|p| p.id == id)
                .ok_or_else(missing)?;
            profile.name = name.to_owned();
            profile.purpose = purpose.to_owned();
            profile.clone()
        } else {
            let profile = Profile {
                id: Uuid::new_v4().to_string(),
                name: name.to_owned(),
                purpose: purpose.to_owned(),
            };
            settings.profiles.push(profile.clone());
            profile
        };

        self.write(&settings)?;
        Ok(profile)
    }

    pub fn rules(&self, text: String) -> Result<(), ApiError> {
        if text.len() > 16_384 {
            return Err(bad("Extra rules exceed 16 KiB."));
        }
        let mut settings = self.read()?;
        settings.extra_rules = text;
        self.write(&settings)
    }

    pub fn directory(&self, profile: &Profile) -> Result<PathBuf, ApiError> {
        let id = canonical_id(&profile.id)?;
        let profiles = self.root.join("profiles");
        let path = profiles.join(id);
        real_directory(&profiles)?;
        real_directory(&path)?;
        Ok(path)
    }

    pub fn delete(&self, id: &str) -> Result<(), ApiError> {
        let mut settings = self.read()?;
        let pos = settings
            .profiles
            .iter()
            .position(|p| p.id == id)
            .ok_or_else(missing)?;

        let directory = self.directory(&settings.profiles[pos])?;
        ensure_idle(&directory)?;
        match fs::remove_dir_all(&directory) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(failure(e)),
        }

        settings.profiles.remove(pos);
        self.write(&settings)
    }

    fn write(&self, settings: &Settings) -> Result<(), ApiError> {
        private_directory(&self.root)?;
        atomic_write(
            &self.root.join("settings.json"),
            &serde_json::to_vec(settings).map_err(failure)?,
        )
    }
}

pub(super) fn private_directory(path: &Path) -> Result<(), ApiError> {
    use std::os::unix::fs::DirBuilderExt;
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => return Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(failure(error)),
    }
    if !real_directory(path)? {
        return Err(bad("Missing browser data directory."));
    }
    Ok(())
}

pub(super) fn atomic_write(path: &Path, data: &[u8]) -> Result<(), ApiError> {
    let mut temp = NamedTempFile::new_in(
        path.parent()
            .ok_or_else(|| bad("Invalid browser data directory."))?,
    )
    .map_err(failure)?;
    temp.write_all(data).map_err(failure)?;
    temp.as_file().sync_all().map_err(failure)?;
    temp.persist(path).map_err(failure)?;
    Ok(())
}

fn canonical_id(value: &str) -> Result<String, ApiError> {
    let id = Uuid::parse_str(value).map_err(|_| missing())?.to_string();
    if id != value {
        return Err(missing());
    }
    Ok(id)
}

pub(super) fn missing() -> ApiError {
    ApiError::NotFound {
        code: "browser_profile_missing",
        message: "Browser profile not found.".into(),
    }
}

fn real_directory(path: &Path) -> Result<bool, ApiError> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => Ok(true),
        Ok(_) => Err(bad("Unexpected entry in browser storage.")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(failure(e)),
    }
}

fn ensure_idle(dir: &Path) -> Result<(), ApiError> {
    match fs::symlink_metadata(dir.join("SingletonLock")) {
        Ok(_) => Err(busy(
            "The profile has a browser lock. Close its browser before deleting it.",
        )),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(failure(e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_renames_and_idempotent_registration_preserve_the_same_directory() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            root: dir.path().join("browser"),
        };
        let new = || ProfileInput {
            name: "Work".into(),
            purpose: "Orders".into(),
            profile_id: None,
        };

        let profile = store.save(new()).unwrap();
        let again = store.save(new()).unwrap();
        assert_eq!(profile.id, again.id);

        let mut conflict = new();
        conflict.purpose = "Different".into();
        assert!(matches!(
            store.save(conflict),
            Err(ApiError::Conflict { .. })
        ));

        let changed = store
            .save(ProfileInput {
                name: "Business".into(),
                profile_id: Some(profile.id.clone()),
                ..new()
            })
            .unwrap();
        assert_eq!(
            store.directory(&changed).unwrap(),
            store.directory(&profile).unwrap()
        );

        let reopened = Store {
            root: store.root.clone(),
        };
        assert_eq!(reopened.read().unwrap().profiles[0].name, "Business");
    }

    #[test]
    fn rejects_invalid_profile_names_and_purposes_before_writing_settings() {
        let data = tempfile::tempdir().unwrap();
        let store = Store {
            root: data.path().join("browser"),
        };

        let mut input = ProfileInput {
            name: "  ".into(),
            purpose: String::new(),
            profile_id: None,
        };
        assert!(matches!(
            store.save(input.clone()),
            Err(ApiError::BadRequest { .. })
        ));

        input.name = "a".repeat(257);
        assert!(matches!(
            store.save(input.clone()),
            Err(ApiError::BadRequest { .. })
        ));

        input.name = "Work".into();
        input.purpose = "a".repeat(2049);
        assert!(matches!(
            store.save(input),
            Err(ApiError::BadRequest { .. })
        ));

        assert!(store.read().unwrap().profiles.is_empty());
    }

    #[test]
    fn extra_rules_use_the_utf8_byte_limit_and_keep_the_last_saved_text() {
        let data = tempfile::tempdir().unwrap();
        let store = Store {
            root: data.path().join("browser"),
        };

        let limit = "é".repeat(8192);
        store.rules(limit.clone()).unwrap();
        assert_eq!(store.read().unwrap().extra_rules, limit);

        assert!(matches!(
            store.rules(format!("{limit}x")),
            Err(ApiError::BadRequest { .. })
        ));
        assert_eq!(store.read().unwrap().extra_rules, limit);
    }

    #[test]
    fn deletion_preserves_a_locked_chromium_profile_and_refuses_a_symlink() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            root: dir.path().join("browser"),
        };
        let p = store
            .save(ProfileInput {
                name: "Work".into(),
                purpose: String::new(),
                profile_id: None,
            })
            .unwrap();

        let profile = store.directory(&p).unwrap();
        fs::create_dir(&profile).unwrap();
        fs::write(profile.join("Cookies"), "fixture").unwrap();

        symlink("host-123", profile.join("SingletonLock")).unwrap();
        assert!(matches!(
            store.delete(&p.id),
            Err(ApiError::Conflict { .. })
        ));
        assert!(profile.join("Cookies").is_file());

        fs::remove_file(profile.join("SingletonLock")).unwrap();
        store.delete(&p.id).unwrap();
        assert!(!profile.exists());
        assert!(store.read().unwrap().profiles.is_empty());

        let other = store
            .save(ProfileInput {
                name: "Other".into(),
                purpose: String::new(),
                profile_id: None,
            })
            .unwrap();

        let outside = dir.path().join("outside");
        fs::create_dir(&outside).unwrap();
        symlink(&outside, store.directory(&other).unwrap()).unwrap();
        assert!(matches!(
            store.delete(&other.id),
            Err(ApiError::BadRequest { .. })
        ));
        assert!(outside.exists());
        assert!(store.delete("../outside").is_err());
    }

    #[test]
    fn never_follows_symlinks_from_rules_or_profile_storage() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let store = Store {
            root: dir.path().join("browser"),
        };
        private_directory(&store.root).unwrap();

        let outside = dir.path().join("outside.json");
        fs::write(&outside, r#"{"profiles":[],"extraRules":"private"}"#).unwrap();
        symlink(&outside, store.root.join("settings.json")).unwrap();
        assert!(store.read().is_err());
        assert!(store.rules("other".to_string()).is_err());
        assert!(fs::read_to_string(outside).unwrap().contains("private"));
    }
}
