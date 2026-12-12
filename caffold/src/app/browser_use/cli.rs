use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::process::Command;
use uuid::Uuid;

use super::{
    ApiError, bad, busy,
    cdp::Page,
    failure,
    store::{Profile, atomic_write, private_directory},
};

// The full Chromium build also runs headless on ARM Linux, where Google
// Chrome packages are unavailable. Both channels expose the same tab protocol.
const CHANNEL: &str = if cfg!(target_os = "linux") {
    "chromium"
} else {
    "chrome"
};

/// Only ask the CLI's currently selected page. URLs and tab indices can be identical or reused.
const SELECTED_TAB: &str = r#"async page => {
  const session = await page.context().newCDPSession(page);
  try {
    const {targetInfo} = await session.send('Target.getTargetInfo');
    const {arguments: args} = await session.send('Browser.getBrowserCommandLine');
    const prefix = '--caffold-browser-session=';
    const owner = args.find(argument => argument.startsWith(prefix))?.slice(prefix.length);
    return { target: targetInfo.targetId, owner };
  } finally {
    await session.detach();
  }
}"#;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Session {
    pub directory: PathBuf,
    pub name: String,
}

impl Session {
    pub fn for_task(sessions: &Path, task: &str) -> Self {
        let digest = format!("{:x}", Sha256::digest(task.as_bytes()));
        let name = format!("cb-{}", &digest[..24]);
        Self {
            directory: sessions.join(&name),
            name,
        }
    }

    pub fn prepared(&self) -> bool {
        self.config_path()
            .symlink_metadata()
            .is_ok_and(|entry| entry.is_file())
    }

    pub fn prepare(&self) -> Result<(), ApiError> {
        let sessions = self
            .directory
            .parent()
            .ok_or_else(|| bad("Missing session directory."))?;
        private_directory(
            sessions
                .parent()
                .ok_or_else(|| bad("Missing browser data directory."))?,
        )?;
        private_directory(sessions)?;
        private_directory(&self.directory)?;

        let parent = self.directory.join(".playwright");
        private_directory(&parent)?;
        let path = self.config_path();
        if let Ok(data) = fs::read(&path) {
            let config: Value = serde_json::from_slice(&data).map_err(failure)?;
            if configured_port(&config).is_some() {
                return Ok(());
            }
        }

        // The registry matches the live CLI workspace. The port is only a
        // discovery hint; Chrome must report the expected owner and generation.
        let reservation = std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(failure)?;
        let port = reservation.local_addr().map_err(failure)?.port();
        let config = json!({
            "browser": {
                "browserName": "chromium",
                "launchOptions": {
                    "channel": CHANNEL,
                    "args": [
                        "--enable-automation",
                        format!("--remote-debugging-port={port}"),
                        "--remote-debugging-address=127.0.0.1",
                        format!("--caffold-browser-session={}", self.name)
                    ]
                }
            }
        });
        atomic_write(&path, &serde_json::to_vec(&config).map_err(failure)?)
    }

    fn config_path(&self) -> PathBuf {
        self.directory.join(".playwright/cli.config.json")
    }

    pub fn for_profile(sessions: &Path, id: &str) -> Self {
        let name = format!("cp-{id}");
        Self {
            directory: sessions.join(&name),
            name,
        }
    }

    /// Only examine the CLI registry here. A tab command can open a blank
    /// page or reset the session idle timer, even if it just lists tabs.
    pub async fn running(&self) -> Result<Option<Running>, ApiError> {
        if !self.directory.is_dir() {
            return Ok(None);
        }

        let bytes = self.run(&["list", "--json"]).await.map_err(failure)?;
        let listing: Listing = serde_json::from_slice(&bytes).map_err(failure)?;
        Ok(listing.browsers.into_iter().find(|s| {
            s.name == self.name
                && (s.workspace == self.directory
                    || s.workspace.canonicalize().is_ok_and(|path| {
                        self.directory.canonicalize().is_ok_and(|ours| path == ours)
                    }))
                && s.status == "open"
        }))
    }

    pub async fn browser(&self, running: &Running) -> Result<Browser, ApiError> {
        let owner = if running.attached {
            let profile = running
                .user_data_dir
                .as_deref()
                .ok_or_else(|| bad("Unknown browser profile."))?;
            let sessions = self
                .directory
                .parent()
                .ok_or_else(|| bad("Invalid workspace."))?;
            let root = sessions.parent().ok_or_else(|| bad("Invalid workspace."))?;

            let id = profile
                .strip_prefix(root.join("profiles"))
                .ok()
                .and_then(Path::to_str)
                .and_then(|s| Uuid::parse_str(s).ok())
                .ok_or_else(|| bad("Not a registered browser profile."))?;
            Self::for_profile(sessions, &id.to_string())
        } else {
            self.clone()
        };

        let config: Value =
            serde_json::from_slice(&fs::read(owner.config_path()).map_err(failure)?)
                .map_err(failure)?;
        let port = configured_port(&config)
            .ok_or_else(|| bad("Reopen the CLI session using the current configuration."))?;

        let url = format!("http://127.0.0.1:{port}/json/version");
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(2))
            .build()
            .map_err(failure)?;

        let bytes = client
            .get(&url)
            .send()
            .await
            .map_err(|_| bad("Browser unavailable."))?
            .error_for_status()
            .map_err(|_| bad("Browser unavailable."))?
            .bytes()
            .await
            .map_err(failure)?;

        let info: Value = serde_json::from_slice(&bytes).map_err(failure)?;
        let prefix = format!("ws://127.0.0.1:{port}/devtools/browser/");
        let generation = info["webSocketDebuggerUrl"]
            .as_str()
            .and_then(|s| s.strip_prefix(&prefix))
            .and_then(|s| Uuid::parse_str(s).ok())
            .ok_or_else(|| bad("Invalid browser endpoint."))?;
        Ok(Browser {
            port,
            generation,
            owner: owner.name,
        })
    }

    pub async fn live(&self) -> Result<Option<Browser>, ApiError> {
        match self.running().await? {
            Some(running) => self.browser(&running).await.map(Some),
            None => Ok(None),
        }
    }

    pub async fn current(&self, browser: &Browser) -> Result<Option<Target>, ApiError> {
        let mut observer = Page::browser(browser).await.map_err(failure)?;
        let pages = observer.pages().await.map_err(failure)?;

        match pages.as_slice() {
            [] => Ok(None),
            [only] => Ok(Some(Target {
                browser: browser.clone(),
                page: only.clone(),
            })),
            _ => {
                let target = self.selected(browser).await?;
                if !pages.contains(&target.page) {
                    return Err(bad("The selected tab changed."));
                }
                Ok(Some(target))
            }
        }
    }

    pub async fn attach_profile(
        &self,
        sessions: &Path,
        profile: &Profile,
        directory: &Path,
    ) -> Result<(), ApiError> {
        if let Some(running) = self.running().await? {
            if !running.attached || running.user_data_dir.as_deref() != Some(directory) {
                return Err(busy(
                    "Detach or close the current Task browser before choosing another profile.",
                ));
            }

            // A CLI attachment can outlive its last tab. Only explicit setup
            // may create a replacement, and it must preserve a live selection.
            let browser = self.browser(&running).await?;
            let mut observer = Page::browser(&browser).await.map_err(failure)?;
            if observer.pages().await.map_err(failure)?.is_empty() {
                self.run(&["tab-new"]).await.map_err(failure)?;
            }
            return Ok(());
        }

        let owner = Self::for_profile(sessions, &profile.id);
        owner.prepare()?;
        if owner.running().await?.is_none() {
            let arg = format!("--profile={}", directory.display());
            owner
                .run(&["open", "about:blank", &arg])
                .await
                .map_err(failure)?;
        }

        let name = format!("--session={}", self.name);
        self.run(&["attach", &owner.name, &name])
            .await
            .map_err(failure)?;

        if self.run(&["tab-new"]).await.is_err() {
            let _ = self.run(&["detach"]).await;
            return Err(bad("Could not open this Task's tab."));
        }
        Ok(())
    }

    pub async fn close_unused(&self, profile: &Path) -> Result<bool, ApiError> {
        if !self.directory.is_dir() || self.running().await?.is_none() {
            return Ok(true);
        }

        let bytes = self
            .run(&["list", "--all", "--json"])
            .await
            .map_err(failure)?;
        let listing: Listing = serde_json::from_slice(&bytes).map_err(failure)?;
        if !listing.browsers.iter().any(|r| {
            r.attached && r.status == "open" && r.user_data_dir.as_deref() == Some(profile)
        }) {
            self.run(&["close"]).await.map_err(failure)?;
            return Ok(true);
        }
        Ok(false)
    }

    pub async fn selected(&self, browser: &Browser) -> Result<Target, ApiError> {
        #[derive(Deserialize)]
        struct Selected {
            target: String,
            owner: String,
        }

        let bytes = self
            .run(&["--raw", "run-code", SELECTED_TAB])
            .await
            .map_err(|_| bad("The selected tab is unavailable."))?;
        let selected: Selected = serde_json::from_slice(&bytes)
            .map_err(|_| bad("The CLI has no selected Chrome tab."))?;

        if selected.owner != browser.owner
            || selected.target.len() != 32
            || !selected.target.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(bad("The selected tab does not belong to this browser."));
        }

        Ok(Target {
            browser: browser.clone(),
            page: selected.target,
        })
    }

    pub async fn run(&self, args: &[&str]) -> io::Result<Vec<u8>> {
        let mut command = Command::new("playwright-cli");
        command
            .current_dir(&self.directory)
            .arg(format!("-s={}", self.name))
            .args(args);
        output(command).await
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Target {
    pub browser: Browser,
    pub page: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Browser {
    pub port: u16,
    pub generation: Uuid,
    pub owner: String,
}

#[derive(Deserialize)]
struct Listing {
    browsers: Vec<Running>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Running {
    name: String,
    workspace: PathBuf,
    status: String,
    pub attached: bool,
    pub user_data_dir: Option<PathBuf>,
}

fn configured_port(config: &Value) -> Option<u16> {
    config["browser"]["launchOptions"]["args"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .find_map(|a| a.strip_prefix("--remote-debugging-port="))?
        .parse::<u16>()
        .ok()
        .filter(|p| *p != 0)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Readiness {
    pub state: &'static str,
    pub channel: &'static str,
    pub version: Option<String>,
}

impl Readiness {
    pub async fn inspect() -> Self {
        let mut cmd = Command::new("playwright-cli");
        cmd.arg("--version");
        match output(cmd).await {
            Ok(stdout) => Self {
                channel: CHANNEL,
                state: "unchecked",
                version: Some(String::from_utf8_lossy(&stdout).trim().to_owned()),
            },
            Err(e) => Self {
                channel: CHANNEL,
                state: if e.kind() == io::ErrorKind::NotFound {
                    "missing"
                } else {
                    "checkFailed"
                },
                version: None,
            },
        }
    }

    pub async fn check() -> Self {
        let mut report = Self::inspect().await;
        if report.version.is_none() {
            return report;
        }

        let result = async {
            let temp = tempfile::tempdir().map_err(failure)?;
            let session =
                Session::for_task(&temp.path().join("sessions"), &Uuid::new_v4().to_string());
            session.prepare()?;

            let opened = session
                .run(&["open", "about:blank", "--idle-timeout=60000"])
                .await;
            let result = match opened {
                Ok(_) => {
                    async {
                        let running = session
                            .running()
                            .await?
                            .ok_or_else(|| bad("Browser closed."))?;
                        let browser = session.browser(&running).await?;
                        let target = session.selected(&browser).await?;
                        Page::connect(&target).await.map_err(failure)?;
                        Ok("ready")
                    }
                    .await
                }
                Err(e) if e.kind() == io::ErrorKind::Other => Ok("browserUnavailable"),
                Err(e) => Err(failure(e)),
            };

            let closed = session.run(&["close"]).await;
            if matches!(result, Ok("ready")) {
                closed.map_err(failure)?;
            }
            result
        }
        .await;
        report.state = result.unwrap_or("checkFailed");
        report
    }
}

async fn output(mut command: Command) -> io::Result<Vec<u8>> {
    command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let result = tokio::time::timeout(Duration::from_secs(20), command.output()).await??;
    if !result.status.success() {
        return Err(io::Error::other(
            "Playwright CLI could not complete the request.",
        ));
    }
    Ok(result.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preparing_an_existing_session_preserves_its_configured_port_and_options() {
        let root = tempfile::tempdir().unwrap();
        let session = Session::for_task(&root.path().join("sessions"), "fixture");
        session.prepare().unwrap();

        let path = session.directory.join(".playwright/cli.config.json");
        let mut config: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let assigned = configured_port(&config).unwrap();
        config["browser"]["launchOptions"]["headless"] = json!(false);
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();

        session.prepare().unwrap();
        let reopened: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(configured_port(&reopened), Some(assigned));
        assert_eq!(reopened, config);
    }
}
