//! Locate and inspect the user's CLI. Installation and updates belong to goose.
use super::GooseError;
use crate::agent::driver::AgentInstallation;
use semver::Version;
use serde::Serialize;
use std::{env, io::ErrorKind, path::PathBuf, process::Stdio, time::Duration};
use tokio::process::Command;

pub(super) const MINIMUM_VERSION: Version = Version::new(1, 64, 0);

#[derive(Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum InstallationStatus {
    Ready {
        version: String,
        executable: String,
    },
    UpdateRequired {
        version: String,
        executable: String,
        minimum_version: String,
    },
    NotInstalled {
        minimum_version: String,
    },
    Unavailable {
        error: String,
    },
}

#[derive(Default)]
pub(super) struct Cli {
    #[cfg(test)]
    pub(super) executable: Option<PathBuf>,
}

impl Cli {
    pub(super) async fn executable(&self) -> Result<PathBuf, GooseError> {
        let (path, version) = self.inspect().await?;
        check_version(&version)?;
        Ok(path)
    }

    pub(super) async fn status(&self) -> InstallationStatus {
        match self.inspect().await {
            Ok((path, version)) => {
                let executable = path.display().to_string();
                if check_version(&version).is_ok() {
                    InstallationStatus::Ready {
                        version,
                        executable,
                    }
                } else if Version::parse(&version).is_ok() {
                    InstallationStatus::UpdateRequired {
                        version,
                        executable,
                        minimum_version: MINIMUM_VERSION.to_string(),
                    }
                } else {
                    InstallationStatus::Unavailable {
                        error: "Unrecognized Goose CLI version".into(),
                    }
                }
            }
            Err(GooseError::NotInstalled) => InstallationStatus::NotInstalled {
                minimum_version: MINIMUM_VERSION.to_string(),
            },
            Err(error) => InstallationStatus::Unavailable {
                error: error.to_string(),
            },
        }
    }

    pub(super) async fn installation(&self) -> AgentInstallation {
        match self.status().await {
            InstallationStatus::Ready { version, .. } => AgentInstallation::Ready { version },
            InstallationStatus::UpdateRequired { version, .. } => AgentInstallation::Unavailable {
                version: Some(version),
            },
            InstallationStatus::NotInstalled { .. } => AgentInstallation::NotInstalled,
            InstallationStatus::Unavailable { .. } => {
                AgentInstallation::Unavailable { version: None }
            }
        }
    }

    async fn inspect(&self) -> Result<(PathBuf, String), GooseError> {
        let path = self.path();
        let output = tokio::time::timeout(
            Duration::from_secs(10),
            Command::new(&path)
                .arg("--version")
                .stdin(Stdio::null())
                .kill_on_drop(true)
                .output(),
        )
        .await
        .map_err(|_| GooseError::Installation("goose --version timed out".into()))?
        .map_err(|error| {
            if error.kind() == ErrorKind::NotFound {
                GooseError::NotInstalled
            } else {
                GooseError::Installation(error.to_string())
            }
        })?;
        if !output.status.success() {
            return Err(GooseError::Installation(format!(
                "goose --version exited with {}",
                output.status
            )));
        }
        let version = String::from_utf8(output.stdout)
            .map_err(|error| GooseError::Installation(error.to_string()))?;
        Ok((path, version.trim().to_owned()))
    }

    pub(super) fn path(&self) -> PathBuf {
        #[cfg(test)]
        if let Some(path) = &self.executable {
            return path.clone();
        }
        if let Some(path) = env::var_os("CAFFOLD_GOOSE_BIN") {
            return PathBuf::from(path);
        }
        if let Some(paths) = env::var_os("PATH") {
            for directory in env::split_paths(&paths) {
                let candidate = directory.join("goose");
                if candidate.is_absolute() && candidate.is_file() {
                    return candidate;
                }
            }
        }
        if let Some(home) = env::var_os("HOME") {
            let candidate = PathBuf::from(home).join(".local/bin/goose");
            if candidate.is_absolute() && candidate.is_file() {
                return candidate;
            }
        }
        PathBuf::from("goose")
    }
}

pub(super) fn check_version(value: &str) -> Result<(), GooseError> {
    let version = Version::parse(value)
        .map_err(|_| GooseError::Installation(format!("unrecognized goose version: {value}")))?;
    if version < MINIMUM_VERSION {
        return Err(GooseError::Installation(format!(
            "Goose CLI {MINIMUM_VERSION} or newer is required; found {version}"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn cli_status_distinguishes_absence_unreadable_version_and_required_update() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("goose");
        let cli = Cli {
            executable: Some(path.clone()),
        };
        assert!(matches!(
            cli.status().await,
            InstallationStatus::NotInstalled { .. }
        ));
        for (version, expected) in [
            ("unknown", "unavailable"),
            ("1.63.9", "updateRequired"),
            ("1.64.0", "ready"),
        ] {
            std::fs::write(
                &path,
                format!("#!/bin/sh\n[ \"$1\" = --version ] || exit 1\necho {version}\n"),
            )
            .unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
            let status = serde_json::to_value(cli.status().await).unwrap();
            assert_eq!(status["state"], expected);
        }
        assert!(matches!(
            cli.installation().await,
            AgentInstallation::Ready { .. }
        ));
        assert_eq!(cli.executable().await.unwrap(), path);
    }

    #[test]
    fn checks_the_verified_baseline_without_pinning_a_patch() {
        assert!(check_version("1.64.0").is_ok());
        assert!(check_version("1.65.0").is_ok());
        assert!(check_version("1.63.9").is_err());
        assert!(check_version("not a CLI").is_err());
    }
}
