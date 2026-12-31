# Caffold Server for macOS

`Caffold Server` packages the Rust server as a portable macOS menu bar application. The browser/PWA remains the primary Caffold interface; this app starts and controls the local server.

## Install

See [Get Started](https://caffold.dev/en/get-started/#install) for installation and first launch.
The macOS application requires an Apple silicon Mac running macOS 14 or later
and is installed with Homebrew:

```sh
brew install --cask panarch/tap/caffold
```

The Cask installs `Caffold Server.app` in `/Applications` and links the bundled
CLI as `caffold`. This document owns bundle construction and native-wrapper
behavior rather than the end-user setup flow. The application is ad-hoc signed
and not Apple-notarized; installation clears its quarantine attribute.

## Build

Source builds require CMake and the Xcode Command Line Tools:

```sh
brew install cmake
xcode-select --install
```

```sh
desktop/macos/package-app build
```

The app is written to `target/caffold-server/Caffold Server.app`. For a new
manual installation, copy the bundle to `/Applications` or transfer it with
AirDrop. Use the local installer below when replacing an existing development
installation.

Create and verify a versioned zip archive with:

```sh
desktop/macos/package-app archive
```

The command uses the committed Cargo lockfile and verifies a temporary bundle
and its archived copy. It preserves any explicit `build` output and writes
the following files.

```text
target/caffold-server/Caffold-Server-<version>-macos-arm64.zip
target/caffold-server/Caffold-Server-<version>-macos-arm64.zip.sha256
```

Maintainers preparing a distribution should follow the [release process](../../docs/operations/release.md).

For a local development replacement of `/Applications/Caffold Server.app`, use
the tracked safe installer and runbook:

```sh
desktop/macos/install-local
```

The [local application development guide](../../docs/development/macos-local-app.md)
documents backup, shutdown, health verification, and rollback behavior.

## Runtime dependencies

- at least one [supported agent CLI](../../README.md#native-agents) configured
  for the server user and available on the wrapper's augmented `PATH`.
  Codex requires the [standalone installation](https://chatgpt.com/codex/install.sh)
  for its daemon. Caffold also checks `~/.grok/bin/grok` and
  `~/.local/bin/grok`, `~/.local/bin/agy` and `~/.local/bin/copilot` for
  the corresponding CLIs
- Git
- GitHub CLI for GitHub views
- Tailscale for the built-in **Remote Access** controls

The bundle contains the Caffold backend and `caffold-runner`; it does not
bundle any vendor's agent CLI. Missing integrations do not prevent the
server from starting. Agent-specific creation fails only for the unavailable
agent, and the menu status reports when Tailscale is unavailable or its Serve
setup fails.

## Runtime behavior

- Caffold listens on `http://127.0.0.1:5178`.
- When requested, the Rust server capability configures tailnet-only Tailscale Serve on HTTPS port 443 for its own localhost target.
- Startup keeps the server in the menu bar without opening the default browser.
- `Open Caffold` in the menu opens the browser; reopening the running app does the same.
- The main menu shows the server status and keeps `Server Settings…`, `Show Logs`,
  and the server controls at the top level.
- `Remote Access` shows Tailscale status and lets you open the Tailnet URL and
  turn Serve on or off.
- **Devices → Add Device…** shows a single-use key to connect a browser.
  The menu bar app registers itself as a device to read status and settings.
  If you revoke it in the browser, choose **Server Settings…** and confirm
  **Reconnect** to register the app again. You can still issue a browser key.
- `System Status` lists **Agents** and **Integrations** in one submenu. Each
  agent has a status icon and a submenu with installation details, a version
  when available, and a link to its settings. Integrations show details for
  Git, GitHub CLI, and Voice.
- The About panel shows the version, source commit, and local package date and time.
- The app [checks for releases](../../docs/operations/release.md#checking-for-releases) at launch and when the menu opens. During a GitHub rate limit, the disabled menu item shows when you can check again.
- `Check for Updates…` checks for a release. Confirming an update runs `caffold update`, which installs the release through Homebrew, restarts Caffold, and puts the previous app back if the new one does not start. The app that is running when the update ends shows its result.
- Data is stored in `~/Library/Application Support/Caffold/data`.
- Voice input uses the provider chosen in **Settings → Voice Input**.
  Downloading the pinned multilingual Whisper `large-v3-turbo` model (about
  1.5 GiB) places it under
  `~/Library/Application Support/Caffold/data/models/whisper`. Caffold
  verifies the download checksum before publishing it, loads it on the first
  transcription, and releases it when another provider is chosen or the model
  is deleted. OpenAI, Gemini, and Grok API keys are saved under
  `~/Library/Application Support/Caffold/data/voice`.
- Voice recordings are captured as 16 kHz mono PCM WAV and sent to this Caffold
  host, which processes them in memory and never persists them. With Whisper
  they stay on the Mac; with OpenAI, Gemini, or Grok the host forwards them to
  that provider. Voice input uses the same connection to the host as the
  rest of the app.
- Logs are stored in `~/Library/Logs/Caffold/caffold.log`.
- The backend reconnects to surviving sessions when the app restarts.
  [Agent runtimes](../../docs/architecture/agent-runtimes.md#runtime-comparison)
  describes which daemon, leader or runner holds each agent's work.

`Server Settings…` controls the installed PWA name, bind mode, port, and
automatic Tailscale Serve startup. Use a distinct name before installing the
PWA to distinguish multiple Caffold servers. Existing installations may need
to be reinstalled after a name change. Local-only binding is the default.
LAN binding is an explicit opt-in and is not required for Tailscale Serve.
Use HTTPS for access from another machine. Your own proxy can
provide that address independently of Serve. See the
[deployment requirements](../../docs/architecture/security-and-approvals.md#trust-boundary).

The server supplies the agent list and installation states through
`GET /api/agent/installations`. Swift refreshes the rows in place while the
provider IDs and their order stay the same.

Swift does not locate the Tailscale CLI, classify its output, derive the
Tailnet URL, or issue Serve commands. It calls the same server capability
used by **Settings → Remote Access**.
The native automatic-start preference and compact on/off and open actions
remain wrapper presentation. The native client calls the local API.
Remote browsers can read Serve status. Changing it requires local access.
Missing integrations disable only their related features. The file browser
and server remain available.

This same boundary applies as settings currently available only in the wrapper
gain browser surfaces. Shared product settings and operations belong behind the
Caffold server API so Swift and the PWA can consume one implementation.
macOS-only launch, bundle, process-ownership, and pre-server failure handling
remain native wrapper responsibilities.

The app only restarts a server process that it started. When it connects to an existing Caffold process, choosing a different port starts a separate app-managed server and leaves the external process untouched. Changing only the bind mode on the occupied port remains blocked.

Updates follow the same ownership rule. Caffold refuses to update while connected to an externally managed server, and only a server the app starts, with `--app-bundle`, offers an update Task in the browser. GitHub is only the release-discovery source; Homebrew remains responsible for downloading, checksum verification, installation, and CLI-link replacement. Manually copied app bundles receive a release-page link instead of being overwritten. The procedure and its records are described in [the macOS update lifecycle](../../docs/operations/release.md#on-macos).
