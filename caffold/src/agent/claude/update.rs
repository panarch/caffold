//! What Settings shows about keeping Claude Code current, and what an update
//! a person asked for did.
//!
//! `claude update` replaces the installed binary and restarts nothing. Every
//! session is a process started from that binary, so one that started before
//! an update keeps running the old one until the runtime restarts. An update
//! here is Claude's own updater followed, whenever a session would otherwise
//! stay behind, by the restart Settings already offers.

mod latest_release;

use std::{
    collections::BTreeMap,
    ffi::OsStr,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::{Arc, atomic::Ordering},
    time::Duration,
};

use semver::Version;
use serde::Serialize;
use serde_json::Value;

use super::{ANSWER_TIMEOUT, ClaudeClient, ClaudeError, Session, config_dir, status};

/// How long Claude's updater may take: a download on a slow link takes
/// minutes, and Codex's updater gets the same.
const UPDATE_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// Where the native installer keeps every version it installed, under the
/// home directory. `~/.local/bin/claude` links into it.
const NATIVE_VERSIONS: &str = ".local/share/claude/versions";

/// How much of what Claude's updater said is kept for Settings. Run without a
/// terminal, 2.1.352 wrote progress and setup warnings to stdout and then one
/// last line saying what it did; a failure is the end of what it complained.
const OUTCOME_LINES: usize = 1;
const COMPLAINT_LINES: usize = 3;

const NOT_ON_PATH: &str = "Caffold could not find claude on this server's PATH.";

/// What Settings shows about keeping Claude Code current.
///
/// Each fact comes from its own source and may be missing, with why under
/// `problems`: the installed version from `claude --version`, the channel
/// from Claude's settings, the newest release on that channel, and the
/// versions the open sessions reported when they started.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClaudeUpdateReport {
    #[serde(skip_serializing_if = "Option::is_none")]
    installed_version: Option<String>,
    /// Whether the `claude` sessions run is the native installer's, the only
    /// installation `claude update` replaces.
    native: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    channel: Option<Channel>,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_version: Option<String>,
    /// Open sessions that reported a version other than the installed one.
    /// Absent when the installed version is not known.
    #[serde(skip_serializing_if = "Option::is_none")]
    sessions_on_other_versions: Option<usize>,
    update: UpdateAvailability,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    problems: BTreeMap<&'static str, String>,
}

/// The release channel Claude's updater follows, from `autoUpdatesChannel`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Channel {
    Latest,
    Stable,
}

impl Channel {
    fn name(self) -> &'static str {
        match self {
            Self::Latest => "latest",
            Self::Stable => "stable",
        }
    }
}

/// Whether an update now would change what runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum UpdateAvailability {
    /// A newer release can be installed, or open sessions run another version
    /// than the installed one.
    Available,
    UpToDate,
    /// The newest release, or the version to compare it with, is unknown.
    Unknown,
}

/// What an update did, judged by the installed version before and after it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClaudeUpdateOutcome {
    status: ClaudeUpdateStatus,
    previous_version: String,
    installed_version: String,
    /// Whether the runtime restarted, so that every session runs the installed
    /// version from its next start.
    restarted: bool,
    /// The last lines Claude's updater wrote.
    message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum ClaudeUpdateStatus {
    Updated,
    NoUpdate,
}

impl ClaudeUpdateOutcome {
    fn summary(&self) -> String {
        match self.status {
            ClaudeUpdateStatus::Updated => format!(
                "Updated Claude Code from {} to {}",
                self.previous_version, self.installed_version
            ),
            ClaudeUpdateStatus::NoUpdate => {
                format!("Claude Code {} is installed", self.installed_version)
            }
        }
    }
}

/// Why an update did not finish.
#[derive(Debug, thiserror::Error)]
pub(crate) enum ClaudeUpdateError {
    /// A restart or another update is already under way.
    #[error("{}", ClaudeError::RuntimeBusy)]
    RuntimeBusy,
    /// The `claude` sessions run is not the native installer's, so whatever
    /// installed it is what updates it.
    #[error(
        "Caffold updates only a native Claude Code installation. Update {0} with the tool that installed it."
    )]
    NotNative(String),
    #[error("{0}")]
    Settings(ClaudeError),
    /// Claude's updater could not run, failed, or left a version Caffold
    /// cannot read.
    #[error("{0}")]
    Failed(String),
    #[error("Claude Code's updater did not finish within {} minutes.", UPDATE_TIMEOUT.as_secs() / 60)]
    TimedOut,
    /// The update finished and the restart that should follow it did not.
    #[error("{}, but the Claude runtime did not restart: {error}", .done.summary())]
    NotRestarted {
        done: ClaudeUpdateOutcome,
        error: ClaudeError,
    },
}

impl ClaudeClient {
    /// What Settings shows about keeping Claude Code current, every source
    /// asked again.
    pub(crate) async fn update_report(&self) -> ClaudeUpdateReport {
        #[cfg(test)]
        if self.inner.runner.is_mock() {
            return stand_in_report();
        }

        let home = config_dir::home();
        let executable = locate(OsStr::new("claude"));
        let native = executable
            .as_deref()
            .is_some_and(|executable| is_native(executable, home.as_deref()));

        let config_dir = match self.config_dir() {
            Ok(config_dir) => config_dir,
            Err(error) => return unreadable_settings(native, error.to_string()),
        };
        let channel = channel(config_dir.as_deref(), home.as_deref()).await;

        let (installed_version, latest_version) = tokio::join!(
            async {
                match &executable {
                    Some(executable) => installed_version(executable, config_dir.as_deref()).await,
                    None => Err(NOT_ON_PATH.to_string()),
                }
            },
            async {
                match &channel {
                    Ok(channel) => Some(latest_release::fetch(*channel).await),
                    Err(_) => None,
                }
            },
        );

        report(Observations {
            native,
            installed_version,
            channel,
            latest_version,
            session_versions: self.session_versions().await,
        })
    }

    /// Run Claude's own updater, on a person's explicit say-so, then restart
    /// the runtime if the installed version changed or an open session runs
    /// another one.
    pub(crate) async fn update(&self) -> Result<ClaudeUpdateOutcome, ClaudeUpdateError> {
        #[cfg(test)]
        if self.inner.runner.is_mock() {
            // A mocked client never updates the Claude Code on the machine the
            // tests run on.
            return Err(ClaudeUpdateError::NotNative(
                "the stand-in claude".to_string(),
            ));
        }
        self.update_from(
            OsStr::new("claude"),
            config_dir::home().as_deref(),
            UPDATE_TIMEOUT,
        )
        .await
    }

    async fn update_from(
        &self,
        program: &OsStr,
        home: Option<&Path>,
        limit: Duration,
    ) -> Result<ClaudeUpdateOutcome, ClaudeUpdateError> {
        let _change = self
            .inner
            .runtime_change
            .try_lock()
            .map_err(|_| ClaudeUpdateError::RuntimeBusy)?;
        let config_dir = self.config_dir().map_err(ClaudeUpdateError::Settings)?;
        let executable =
            locate(program).ok_or_else(|| ClaudeUpdateError::Failed(NOT_ON_PATH.to_string()))?;
        if !is_native(&executable, home) {
            return Err(ClaudeUpdateError::NotNative(
                executable.display().to_string(),
            ));
        }

        let ran = run_update(&executable, config_dir.as_deref(), limit).await?;
        let behind = self
            .session_versions()
            .await
            .iter()
            .any(|version| runs_other(version, &ran.installed));
        let done = ran.outcome(ran.installed != ran.previous || behind);
        if done.restarted {
            self.replace_runner()
                .await
                .map_err(|error| ClaudeUpdateError::NotRestarted {
                    done: done.clone(),
                    error,
                })?;
        }
        Ok(done)
    }

    /// The versions the sessions still running said they were when they
    /// started. A session taken back up from the runner has said nothing
    /// until its next start and is not counted.
    async fn session_versions(&self) -> Vec<String> {
        let sessions: Vec<Arc<Session>> =
            self.inner.sessions.lock().await.values().cloned().collect();
        let mut versions = Vec::new();
        for session in sessions {
            if session.closing.load(Ordering::Relaxed) {
                continue;
            }
            if let Some(version) = session
                .state
                .lock()
                .await
                .introduction
                .as_ref()
                .and_then(|introduction| introduction.version.clone())
            {
                versions.push(version);
            }
        }
        versions
    }
}

struct Observations {
    native: bool,
    installed_version: Result<Version, String>,
    channel: Result<Channel, String>,
    /// Not asked when the channel is unknown.
    latest_version: Option<Result<Version, String>>,
    session_versions: Vec<String>,
}

fn report(observations: Observations) -> ClaudeUpdateReport {
    let mut problems = BTreeMap::new();
    let installed = answered(
        "installation",
        observations.installed_version,
        &mut problems,
    );
    let channel = answered("channel", observations.channel, &mut problems);
    let latest = observations
        .latest_version
        .and_then(|latest| answered("latestVersion", latest, &mut problems));
    let sessions_on_other_versions = installed.as_ref().map(|installed| {
        observations
            .session_versions
            .iter()
            .filter(|version| runs_other(version, installed))
            .count()
    });
    let update = availability(
        installed.as_ref(),
        latest.as_ref(),
        sessions_on_other_versions.unwrap_or_default(),
    );
    ClaudeUpdateReport {
        installed_version: installed.map(|version| version.to_string()),
        native: observations.native,
        channel,
        latest_version: latest.map(|version| version.to_string()),
        sessions_on_other_versions,
        update,
        problems,
    }
}

/// The report when the config directory every source is read under cannot
/// be read.
fn unreadable_settings(native: bool, problem: String) -> ClaudeUpdateReport {
    ClaudeUpdateReport {
        installed_version: None,
        native,
        channel: None,
        latest_version: None,
        sessions_on_other_versions: None,
        update: UpdateAvailability::Unknown,
        problems: BTreeMap::from([("settings", problem)]),
    }
}

fn answered<T>(
    source: &'static str,
    result: Result<T, String>,
    problems: &mut BTreeMap<&'static str, String>,
) -> Option<T> {
    match result {
        Ok(value) => Some(value),
        Err(problem) => {
            problems.insert(source, problem);
            None
        }
    }
}

/// Sessions on another version than the installed one take it up with a
/// restart, whatever the newest release is. Otherwise the newest release is
/// compared with what is installed.
fn availability(
    installed: Option<&Version>,
    latest: Option<&Version>,
    sessions_on_other_versions: usize,
) -> UpdateAvailability {
    match (installed, latest) {
        (Some(_), _) if sessions_on_other_versions > 0 => UpdateAvailability::Available,
        (Some(installed), Some(latest)) if latest > installed => UpdateAvailability::Available,
        (Some(_), Some(_)) => UpdateAvailability::UpToDate,
        _ => UpdateAvailability::Unknown,
    }
}

fn runs_other(version: &str, installed: &Version) -> bool {
    Version::parse(version).ok().as_ref() != Some(installed)
}

/// The `claude` a session would run: `program` itself when it names a path,
/// otherwise the first executable of that name on `PATH`, which is where the
/// runner finds it.
fn locate(program: &OsStr) -> Option<PathBuf> {
    let named = Path::new(program);
    if named.components().count() > 1 {
        return named.is_file().then(|| named.to_path_buf());
    }
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths)
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(program))
        .find(|candidate| {
            candidate.metadata().is_ok_and(|metadata| {
                metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
            })
        })
}

/// Whether `executable`, once every link is followed, is one of the versions
/// the native installer keeps. Since 2.1.353 a version there is itself a link
/// into an app bundle beside it, which this follows too.
fn is_native(executable: &Path, home: Option<&Path>) -> bool {
    let Some(home) = home else {
        return false;
    };
    match (
        std::fs::canonicalize(executable),
        std::fs::canonicalize(home.join(NATIVE_VERSIONS)),
    ) {
        (Ok(binary), Ok(versions)) => binary.starts_with(versions),
        _ => false,
    }
}

/// The channel `claude update` follows: `autoUpdatesChannel` in the config
/// directory's `settings.json`, and `latest` when nothing names one.
async fn channel(config_dir: Option<&str>, home: Option<&Path>) -> Result<Channel, String> {
    let directory = config_dir
        .map(str::to_string)
        .or_else(|| config_dir::default_dir(home))
        .ok_or("Caffold cannot tell where Claude keeps its settings: HOME is not set.")?;
    let path = Path::new(&directory).join("settings.json");
    match tokio::fs::read_to_string(&path).await {
        Ok(settings) => {
            channel_of(&settings).map_err(|problem| format!("{}: {problem}", path.display()))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Channel::Latest),
        Err(error) => Err(format!(
            "Caffold could not read {}: {error}",
            path.display()
        )),
    }
}

fn channel_of(settings: &str) -> Result<Channel, String> {
    let settings: Value = serde_json::from_str(settings)
        .map_err(|error| format!("not JSON Caffold can read ({error})"))?;
    match settings.get("autoUpdatesChannel") {
        None => Ok(Channel::Latest),
        Some(Value::String(channel)) if channel == "latest" => Ok(Channel::Latest),
        Some(Value::String(channel)) if channel == "stable" => Ok(Channel::Stable),
        Some(other) => Err(format!(
            "autoUpdatesChannel names a channel Caffold does not know: {other}"
        )),
    }
}

/// The version `--version` names, read under the config directory the update
/// runs under.
async fn installed_version(executable: &Path, config_dir: Option<&str>) -> Result<Version, String> {
    let whole = tokio::time::timeout(
        ANSWER_TIMEOUT,
        status::version_under(executable.as_os_str(), config_dir),
    )
    .await
    .map_err(|_| {
        format!(
            "claude did not answer --version within {} seconds",
            ANSWER_TIMEOUT.as_secs()
        )
    })?
    .map_err(|problem| problem.to_string())?;
    whole
        .split_whitespace()
        .next()
        .and_then(|version| Version::parse(version).ok())
        .ok_or_else(|| format!("claude answered --version with {whole:?}, which names no version"))
}

/// What Claude's updater did, as the installed version shows it.
struct UpdateRun {
    previous: Version,
    installed: Version,
    said: String,
}

impl UpdateRun {
    fn outcome(&self, restarted: bool) -> ClaudeUpdateOutcome {
        ClaudeUpdateOutcome {
            status: if self.installed == self.previous {
                ClaudeUpdateStatus::NoUpdate
            } else {
                ClaudeUpdateStatus::Updated
            },
            previous_version: self.previous.to_string(),
            installed_version: self.installed.to_string(),
            restarted,
            message: self.said.clone(),
        }
    }
}

/// Run `claude update` with no terminal and judge it by the version read
/// again afterwards. Its exit code alone cannot say: an updater that found
/// another one already at work has exited 0 having installed nothing, and one
/// that installed and then failed tidying up has changed the version all the
/// same.
async fn run_update(
    executable: &Path,
    config_dir: Option<&str>,
    limit: Duration,
) -> Result<UpdateRun, ClaudeUpdateError> {
    let previous = installed_version(executable, config_dir)
        .await
        .map_err(ClaudeUpdateError::Failed)?;

    let mut asked = status::command(executable.as_os_str(), &["update"]);
    config_dir::apply(&mut asked, config_dir);
    let output = tokio::time::timeout(limit, asked.output())
        .await
        .map_err(|_| ClaudeUpdateError::TimedOut)?
        .map_err(|error| {
            ClaudeUpdateError::Failed(format!("could not run claude update: {error}"))
        })?;

    let installed = installed_version(executable, config_dir)
        .await
        .map_err(|problem| {
            ClaudeUpdateError::Failed(format!("Claude Code's updater finished, but {problem}"))
        })?;
    if installed == previous && !output.status.success() {
        let complaint = said([&output.stderr, &output.stdout], COMPLAINT_LINES)
            .unwrap_or_else(|| format!("claude update exited with {}", output.status));
        return Err(ClaudeUpdateError::Failed(complaint));
    }
    Ok(UpdateRun {
        previous,
        installed,
        said: said([&output.stdout, &output.stderr], OUTCOME_LINES).unwrap_or_default(),
    })
}

/// The last `count` lines of the first of `streams` that holds any, as a
/// terminal would have left them: colour and cursor codes removed, and a
/// line redrawn after a carriage return kept as redrawn.
fn said(streams: [&[u8]; 2], count: usize) -> Option<String> {
    streams.into_iter().find_map(|stream| {
        let lines: Vec<String> = String::from_utf8_lossy(stream)
            .lines()
            .map(|line| without_escapes(line.rsplit('\r').next().unwrap_or_default()))
            .map(|line| line.trim().to_string())
            .filter(|line| !line.is_empty())
            .collect();
        (!lines.is_empty()).then(|| lines[lines.len().saturating_sub(count)..].join("\n"))
    })
}

fn without_escapes(line: &str) -> String {
    let mut kept = String::with_capacity(line.len());
    let mut characters = line.chars();
    while let Some(character) = characters.next() {
        if character != '\u{1b}' {
            kept.push(character);
        } else if characters.next() == Some('[') {
            for character in characters.by_ref() {
                if ('@'..='~').contains(&character) {
                    break;
                }
            }
        }
    }
    kept
}

/// What a mocked client reports: nothing read from the machine the tests run
/// on, and no release channel asked.
#[cfg(test)]
fn stand_in_report() -> ClaudeUpdateReport {
    ClaudeUpdateReport {
        installed_version: Some("0.0.0".to_string()),
        native: true,
        channel: Some(Channel::Latest),
        latest_version: Some("0.0.0".to_string()),
        sessions_on_other_versions: Some(0),
        update: UpdateAvailability::UpToDate,
        problems: BTreeMap::new(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::test_support::{
        CWD, REPORT_TIMEOUT, SESSION, init_frame, next_session_event, options,
    };
    use super::*;
    use crate::agent::driver::{ModelOption, ModelReasoning};

    fn version(version: &str) -> Version {
        Version::parse(version).unwrap()
    }

    fn native_home() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("src/agent/claude/update/fixtures/native-home")
    }

    fn native_claude() -> PathBuf {
        native_home().join(".local/bin/claude")
    }

    /// A config directory the fake `claude` keeps its state in, with
    /// `installed` installed and each of `files` written beside it.
    fn claude_state(installed: &str, files: &[(&str, &str)]) -> tempfile::TempDir {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join("installed"), installed).unwrap();
        for (name, contents) in files {
            std::fs::write(directory.path().join(name), contents).unwrap();
        }
        directory
    }

    fn some_model() -> ModelOption {
        ModelOption {
            model: "opus".to_string(),
            display_name: "Opus".to_string(),
            description: None,
            is_default: true,
            reasoning: ModelReasoning::unsupported(),
            speeds: Vec::new(),
            supports_auto_mode: true,
        }
    }

    /// A client running under `state` whose model list a restart would
    /// forget, holding one session that said it was `session_version`.
    async fn client_with_session_on(
        state: &tempfile::TempDir,
        session_version: &str,
    ) -> ClaudeClient {
        let (client, runner) = ClaudeClient::mock();
        client
            .run_new_tasks_under(state.path().to_str().unwrap())
            .await;
        let mut events = client.subscribe();
        let mut init = init_frame(SESSION);
        init["claude_code_version"] = json!(session_version);
        runner.greet_next_session_with(vec![init]).await;
        client
            .open_conversation(SESSION, CWD, None, &options("opus"))
            .await
            .expect("the conversation opens");
        next_session_event(&mut events, "settings").await;
        client.offer_models(vec![some_model()]).await;
        client
    }

    async fn restarted(client: &ClaudeClient) -> bool {
        client.inner.models.lock().await.is_none()
    }

    #[test]
    fn a_restart_that_failed_after_an_update_says_both() {
        let done = UpdateRun {
            previous: version("2.1.337"),
            installed: version("2.1.353"),
            said: String::new(),
        }
        .outcome(true);

        assert_eq!(
            ClaudeUpdateError::NotRestarted {
                done,
                error: ClaudeError::Runner("the socket refused".to_string()),
            }
            .to_string(),
            "Updated Claude Code from 2.1.337 to 2.1.353, but the Claude runtime did not restart: The Claude runner is unavailable: the socket refused"
        );
    }

    #[test]
    fn a_restart_that_failed_without_an_update_says_what_is_installed() {
        let done = UpdateRun {
            previous: version("2.1.353"),
            installed: version("2.1.353"),
            said: String::new(),
        }
        .outcome(true);

        assert_eq!(
            ClaudeUpdateError::NotRestarted {
                done,
                error: ClaudeError::Runner("the socket refused".to_string()),
            }
            .to_string(),
            "Claude Code 2.1.353 is installed, but the Claude runtime did not restart: The Claude runner is unavailable: the socket refused"
        );
    }

    #[tokio::test]
    async fn an_update_while_the_runtime_changes_is_refused() {
        let state = claude_state("2.1.337", &[("next", "2.1.353")]);
        let client = client_with_session_on(&state, "2.1.337").await;
        let _restart = client.inner.runtime_change.lock().await;

        let error = tokio::time::timeout(
            REPORT_TIMEOUT,
            client.update_from(
                native_claude().as_os_str(),
                Some(&native_home()),
                UPDATE_TIMEOUT,
            ),
        )
        .await
        .expect("the update answers at once")
        .expect_err("a restart is under way");

        assert!(matches!(error, ClaudeUpdateError::RuntimeBusy), "{error:?}");
        assert_eq!(
            error.to_string(),
            "Wait for the current Claude runtime restart or update to finish."
        );
        assert_eq!(
            std::fs::read_to_string(state.path().join("installed")).unwrap(),
            "2.1.337",
            "the updater never ran"
        );
    }

    #[tokio::test]
    async fn an_installation_the_native_installer_did_not_make_is_refused() {
        let state = claude_state("2.1.337", &[("next", "2.1.353")]);
        let client = client_with_session_on(&state, "2.1.337").await;
        let elsewhere = tempfile::tempdir().unwrap();

        let error = client
            .update_from(
                native_claude().as_os_str(),
                Some(elsewhere.path()),
                UPDATE_TIMEOUT,
            )
            .await
            .expect_err("only native installations are updated");

        assert!(
            matches!(error, ClaudeUpdateError::NotNative(_)),
            "{error:?}"
        );
        assert_eq!(
            std::fs::read_to_string(state.path().join("installed")).unwrap(),
            "2.1.337",
            "the updater never ran"
        );
    }

    #[tokio::test]
    async fn an_updater_past_its_bound_is_stopped_and_reported() {
        let state = claude_state("2.1.337", &[("hang", "")]);
        let client = client_with_session_on(&state, "2.1.321").await;

        let error = client
            .update_from(
                native_claude().as_os_str(),
                Some(&native_home()),
                Duration::from_millis(200),
            )
            .await
            .expect_err("the updater never finishes");

        assert!(matches!(error, ClaudeUpdateError::TimedOut), "{error:?}");
        assert_eq!(
            error.to_string(),
            "Claude Code's updater did not finish within 10 minutes."
        );
        assert!(!restarted(&client).await);
    }

    #[tokio::test]
    async fn an_updater_that_left_claude_naming_no_version_says_so() {
        let state = claude_state("2.1.337", &[("next", "broken")]);
        let client = client_with_session_on(&state, "2.1.321").await;

        let error = client
            .update_from(
                native_claude().as_os_str(),
                Some(&native_home()),
                UPDATE_TIMEOUT,
            )
            .await
            .expect_err("what the updater left names no version");

        assert!(
            matches!(&error, ClaudeUpdateError::Failed(message) if message == r#"Claude Code's updater finished, but claude answered --version with "broken (Claude Code)", which names no version"#),
            "{error:?}"
        );
        assert!(!restarted(&client).await);
    }

    #[tokio::test]
    async fn a_failed_update_says_what_claude_said_and_restarts_nothing() {
        let state = claude_state(
            "2.1.337",
            &[
                ("complaint", "\x1b[31mError: network unreachable\x1b[0m\n"),
                ("exit", "1"),
            ],
        );
        let client = client_with_session_on(&state, "2.1.321").await;

        let error = client
            .update_from(
                native_claude().as_os_str(),
                Some(&native_home()),
                UPDATE_TIMEOUT,
            )
            .await
            .expect_err("nothing changed and the updater failed");

        assert!(
            matches!(&error, ClaudeUpdateError::Failed(message) if message == "Error: network unreachable"),
            "{error:?}"
        );
        assert!(!restarted(&client).await);
    }

    #[tokio::test]
    async fn a_changed_version_counts_even_when_the_updater_then_failed() {
        let state = claude_state(
            "2.1.337",
            &[
                ("next", "2.1.353"),
                ("complaint", "could not remove 2.1.321\n"),
                ("exit", "1"),
            ],
        );
        let client = client_with_session_on(&state, "2.1.353").await;

        let done = client
            .update_from(
                native_claude().as_os_str(),
                Some(&native_home()),
                UPDATE_TIMEOUT,
            )
            .await
            .expect("the version changed");

        assert_eq!(done.status, ClaudeUpdateStatus::Updated);
        assert!(done.restarted);
    }

    #[tokio::test]
    async fn a_changed_version_is_an_update_and_restarts_the_runtime() {
        let state = claude_state(
            "2.1.337",
            &[
                ("next", "2.1.353"),
                (
                    "said",
                    "Successfully updated from 2.1.337 to version 2.1.353\n",
                ),
            ],
        );
        let client = client_with_session_on(&state, "2.1.337").await;

        let done = client
            .update_from(
                native_claude().as_os_str(),
                Some(&native_home()),
                UPDATE_TIMEOUT,
            )
            .await
            .expect("the update finishes");

        assert_eq!(
            serde_json::to_value(&done).unwrap(),
            json!({
                "status": "updated",
                "previousVersion": "2.1.337",
                "installedVersion": "2.1.353",
                "restarted": true,
                "message": "Successfully updated from 2.1.337 to version 2.1.353"
            })
        );
        assert!(restarted(&client).await);
    }

    #[tokio::test]
    async fn the_same_version_leaves_every_session_running() {
        let state = claude_state(
            "2.1.353",
            &[(
                "said",
                "Another Claude process is updating. Try again in a moment.\n",
            )],
        );
        let client = client_with_session_on(&state, "2.1.353").await;

        let done = client
            .update_from(
                native_claude().as_os_str(),
                Some(&native_home()),
                UPDATE_TIMEOUT,
            )
            .await
            .expect("the update finishes");

        assert_eq!(done.status, ClaudeUpdateStatus::NoUpdate);
        assert!(!done.restarted);
        assert_eq!(
            done.message,
            "Another Claude process is updating. Try again in a moment."
        );
        assert!(!restarted(&client).await);
    }

    #[tokio::test]
    async fn a_session_on_another_version_restarts_even_without_an_update() {
        let state = claude_state(
            "2.1.353",
            &[("said", "Claude Code is up to date (2.1.353)\n")],
        );
        let client = client_with_session_on(&state, "2.1.337").await;

        let done = client
            .update_from(
                native_claude().as_os_str(),
                Some(&native_home()),
                UPDATE_TIMEOUT,
            )
            .await
            .expect("the update finishes");

        assert_eq!(done.status, ClaudeUpdateStatus::NoUpdate);
        assert!(done.restarted);
        assert!(restarted(&client).await);
    }

    #[test]
    fn reports_every_fact_that_answered_in_camel_case() {
        let report = report(Observations {
            native: true,
            installed_version: Ok(version("2.1.337")),
            channel: Ok(Channel::Stable),
            latest_version: Some(Ok(version("2.1.352"))),
            session_versions: vec![
                "2.1.337".to_string(),
                "2.1.321".to_string(),
                "not a version".to_string(),
            ],
        });

        assert_eq!(
            serde_json::to_value(report).unwrap(),
            json!({
                "installedVersion": "2.1.337",
                "native": true,
                "channel": "stable",
                "latestVersion": "2.1.352",
                "sessionsOnOtherVersions": 2,
                "update": "available"
            })
        );
    }

    #[test]
    fn a_source_that_could_not_answer_leaves_its_reason_and_no_value() {
        let report = report(Observations {
            native: false,
            installed_version: Err(NOT_ON_PATH.to_string()),
            channel: Ok(Channel::Latest),
            latest_version: Some(Err(
                "The Claude Code release channel answered HTTP 503 Service Unavailable."
                    .to_string(),
            )),
            session_versions: vec!["2.1.337".to_string()],
        });

        assert_eq!(
            serde_json::to_value(report).unwrap(),
            json!({
                "native": false,
                "channel": "latest",
                "update": "unknown",
                "problems": {
                    "installation": NOT_ON_PATH,
                    "latestVersion": "The Claude Code release channel answered HTTP 503 Service Unavailable."
                }
            })
        );
    }

    #[test]
    fn an_unknown_channel_asks_no_release_and_names_only_itself() {
        let report = report(Observations {
            native: true,
            installed_version: Ok(version("2.1.337")),
            channel: Err("settings.json: not JSON Caffold can read".to_string()),
            latest_version: None,
            session_versions: Vec::new(),
        });

        assert_eq!(report.update, UpdateAvailability::Unknown);
        assert_eq!(
            report.problems,
            BTreeMap::from([(
                "channel",
                "settings.json: not JSON Caffold can read".to_string()
            )])
        );
    }

    #[test]
    fn unreadable_settings_answer_for_every_source() {
        assert_eq!(
            serde_json::to_value(unreadable_settings(
                true,
                "Claude settings cannot be read: denied".to_string()
            ))
            .unwrap(),
            json!({
                "native": true,
                "update": "unknown",
                "problems": { "settings": "Claude settings cannot be read: denied" }
            })
        );
    }

    #[test]
    fn decides_whether_an_update_would_change_what_runs() {
        let installed = version("2.1.337");
        for (installed, latest, behind, expected) in [
            (
                Some(&installed),
                Some(version("2.1.353")),
                0,
                UpdateAvailability::Available,
            ),
            (
                Some(&installed),
                Some(version("2.1.337")),
                0,
                UpdateAvailability::UpToDate,
            ),
            (
                Some(&installed),
                Some(version("2.1.320")),
                0,
                UpdateAvailability::UpToDate,
            ),
            (
                Some(&installed),
                Some(version("2.1.337")),
                2,
                UpdateAvailability::Available,
            ),
            (Some(&installed), None, 1, UpdateAvailability::Available),
            (Some(&installed), None, 0, UpdateAvailability::Unknown),
            (
                None,
                Some(version("2.1.353")),
                0,
                UpdateAvailability::Unknown,
            ),
        ] {
            assert_eq!(
                availability(installed, latest.as_ref(), behind),
                expected,
                "installed {installed:?}, latest {latest:?}, behind {behind}"
            );
        }
    }

    #[test]
    fn locates_a_named_path_without_searching() {
        assert_eq!(locate(native_claude().as_os_str()), Some(native_claude()));
        assert_eq!(
            locate(native_home().join(".local/bin/missing").as_os_str()),
            None
        );
    }

    #[test]
    fn only_the_native_installers_versions_are_native() {
        let home = native_home();

        assert!(is_native(&native_claude(), Some(&home)));
        assert!(is_native(
            &home.join(".local/share/claude/versions/fake-claude"),
            Some(&home)
        ));

        let elsewhere = tempfile::tempdir().unwrap();
        assert!(!is_native(&native_claude(), Some(elsewhere.path())));
        assert!(!is_native(&native_claude(), None));
        assert!(!is_native(&home.join(".local/bin/missing"), Some(&home)));
    }

    #[test]
    fn a_version_linked_into_an_app_bundle_is_still_native() {
        let home = tempfile::tempdir().unwrap();
        let versions = home.path().join(NATIVE_VERSIONS);
        let bundle =
            versions.join("bundles/2.1.353@aa46899d581d.e963dbee/claude.app/Contents/MacOS");
        std::fs::create_dir_all(&bundle).unwrap();
        std::fs::write(bundle.join("claude"), "").unwrap();
        std::os::unix::fs::symlink(
            "bundles/2.1.353@aa46899d581d.e963dbee/claude.app/Contents/MacOS/claude",
            versions.join("2.1.353"),
        )
        .unwrap();
        std::fs::create_dir_all(home.path().join(".local/bin")).unwrap();
        std::os::unix::fs::symlink(
            versions.join("2.1.353"),
            home.path().join(".local/bin/claude"),
        )
        .unwrap();

        assert!(is_native(
            &home.path().join(".local/bin/claude"),
            Some(home.path())
        ));
    }

    #[tokio::test]
    async fn the_channel_is_latest_until_settings_name_another() {
        let config_dir = tempfile::tempdir().unwrap();
        let directory = config_dir.path().to_str().unwrap();

        assert_eq!(channel(Some(directory), None).await, Ok(Channel::Latest));

        std::fs::write(
            config_dir.path().join("settings.json"),
            r#"{"autoUpdatesChannel":"stable"}"#,
        )
        .unwrap();
        assert_eq!(channel(Some(directory), None).await, Ok(Channel::Stable));

        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir(home.path().join(".claude")).unwrap();
        std::fs::write(home.path().join(".claude/settings.json"), "[").unwrap();
        let problem = channel(None, Some(home.path())).await.unwrap_err();
        assert!(
            problem.contains(".claude/settings.json: not JSON"),
            "{problem}"
        );

        let unreadable = tempfile::tempdir().unwrap();
        std::fs::create_dir(unreadable.path().join("settings.json")).unwrap();
        let problem = channel(unreadable.path().to_str(), None).await.unwrap_err();
        assert!(
            problem.starts_with("Caffold could not read ") && problem.contains("settings.json: "),
            "{problem}"
        );

        assert!(
            channel(None, None)
                .await
                .unwrap_err()
                .contains("HOME is not set")
        );
    }

    #[test]
    fn reads_the_channel_claude_update_follows() {
        for (settings, expected) in [
            (r#"{"model":"opus"}"#, Ok(Channel::Latest)),
            (r#"{"autoUpdatesChannel":"latest"}"#, Ok(Channel::Latest)),
            (r#"{"autoUpdatesChannel":"stable"}"#, Ok(Channel::Stable)),
            (
                r#"{"autoUpdatesChannel":"beta"}"#,
                Err(
                    r#"autoUpdatesChannel names a channel Caffold does not know: "beta""#
                        .to_string(),
                ),
            ),
        ] {
            assert_eq!(channel_of(settings), expected, "{settings}");
        }
        assert!(
            channel_of("{\"autoUpdatesChannel\":")
                .unwrap_err()
                .starts_with("not JSON Caffold can read")
        );
    }

    #[test]
    fn keeps_the_last_lines_as_a_terminal_would_show_them() {
        // What 2.1.352 wrote to stdout for `claude update` with no terminal
        // on 2026-12-21, from a home whose ~/.local/bin was not on PATH.
        let updated = r#"Current version: 2.1.352
Checking for updates to latest version…

Warning: Native installation exists but ~/.local/bin is not in your PATH
Fix: Run: echo 'export PATH="$HOME/.local/bin:$PATH"' >> your shell config file then open a new terminal or run: source your shell config file
Updating to 2.1.353…
Successfully updated from 2.1.352 to version 2.1.353
"#;
        assert_eq!(
            said([updated.as_bytes(), b""], OUTCOME_LINES).as_deref(),
            Some("Successfully updated from 2.1.352 to version 2.1.353")
        );
        assert_eq!(
            said(
                [
                    b"",
                    b"\x1b[31mError: \x1b[0mdownload failed\nRetrying 1\rRetrying 2\n\n"
                ],
                COMPLAINT_LINES
            )
            .as_deref(),
            Some("Error: download failed\nRetrying 2")
        );
        assert_eq!(said([b"", b"\n"], COMPLAINT_LINES), None);
    }
}
