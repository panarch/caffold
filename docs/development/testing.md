# Testing Caffold

Run the smallest test that exercises the changed owner first. Before handoff,
expand to every boundary affected by the change. A mocked browser test,
protocol/schema check, live agent run, and installed macOS application check
provide different evidence and must be reported separately.

## Setup

The npm package lives in `frontend/`. Run every JavaScript and browser command
from that directory; Rust and release commands stay at the repository root.

Use Node.js 26 LTS and the committed npm lockfile:

```sh
cd frontend
npm ci
npx playwright install chromium
```

`npm ci` also installs the Lit release the server embeds and the TypeScript
compiler, so it comes before the Rust checks as well as the browser suites.
Cargo builds run tsc on Node.js to compile the frontend's TypeScript modules
and stop on a type error, and `npm run test:unit` runs the unit tests from
tsc's output.

Rust checks use the 1.97.0 toolchain pinned by `rust-toolchain.toml`. Both
workspace members declare Rust 1.97 as their minimum version in `Cargo.toml`.

## Rust

```sh
cargo test
cargo fmt --check
cargo clippy --all-targets -- -D warnings
```

Prefer an owner-focused `cargo test <name>` while iterating. Run the full suite
when the change crosses storage, process, HTTP, Git, or agent integration
boundaries.

Coverage is supporting evidence, not a replacement for boundary tests. When
`cargo-llvm-cov` is installed, measure the affected production path and inspect
its missing lines:

```sh
cargo llvm-cov --summary-only
cargo llvm-cov report --text --show-missing-lines
```

Caffold does not currently enforce a repository-wide coverage percentage.
Explain the production paths measured and any integration boundary the coverage
run did not exercise.

The opt-in macOS capture check blocks the sole Tokio worker and log writer and
verifies a real stack report. It needs `/usr/bin/sample` permission and must run
with `--exact` because it owns the process's global log subscriber:

```sh
cargo test --locked -p caffold --lib app::stall::tests::a_blocked_runtime_automatically_saves_real_macos_thread_stacks -- --ignored --exact --nocapture
```

## JavaScript and browser tests

Commands are owned by the thing they verify rather than by one package, so each
one records where it runs from and what it needs:

| Command | Run from | Requires | Boundary |
| --- | --- | --- | --- |
| `npm run typecheck` | `frontend/` | Node | TypeScript types of the frontend's `.ts` modules |
| `npm run lint` | `frontend/` | Node | Biome formatting and lint rules for `.ts` and `.css` files, plus TypeScript import order |
| `npm run test:unit` | `frontend/` | Node | all focused frontend Node unit tests |
| `npm run test:contract` | `frontend/` | Node | frontend policy and browser-infrastructure contracts, plus the repository, release, and protocol contracts that have not yet moved to an owner |
| `npm run test:e2e` | `frontend/` | Node, Chromium, a built server | deterministic fixture-backed Playwright coverage |
| `npm run test:localization-layout` | `frontend/` | Node, Chromium, CJK fallback fonts | measures translated labels and descriptions in width-sensitive controls |
| `cargo test --test codex_protocol -- --ignored` | repository root | installed Codex CLI | Codex CLI schema compatibility without authentication or model usage |
| `cargo test -p caffold --lib codex -- --ignored --list` | repository root | Rust test toolchain | discover Codex backend live checks; execution requirements depend on the selected test |
| `npm run test:font-presets` | `frontend/` | Chromium and the upstream release servers | installs and renders the published fonts |
| `npm run test:codex-live` | `frontend/` | authenticated Codex CLI | authenticated Codex browser coverage with model usage |
| `cargo test -p caffold-runner --test live -- --ignored` | repository root | authenticated Claude CLI | that Claude still returns an unanswered permission request to a client that reattaches, with model usage |
| `cargo test -p caffold --test claude_live -- --ignored --test-threads=1` | repository root | authenticated Claude CLI, built `caffold-runner` | what a person sees when the backend is replaced or the runner is killed under a working Claude Task, that each permission decision does what it says, that the agent reaches the tool Caffold serves it, that the installation reports its status, and that a confirmed update installs the newest Claude Code in a temporary home and restarts the runtime, with model usage |
| `cargo test -p caffold --test task_management_live -- --ignored --test-threads=1` | repository root | built `caffold` and `caffold-runner`, signed-in agent CLIs | Task creation, delegation and replies across agents with model usage |
| `cargo test -p caffold --lib -- agent::grok` | repository root | Rust test toolchain | the Grok driver against a scripted leader that answers as `grok 1.0.30` did: creation, turns, approvals, history, worktree moves, reconnection, and the Settings report, without an installed Grok |
| `cargo test -p caffold --test antigravity_live cli_ -- --ignored --test-threads=1` | repository root | installed Antigravity CLI 1.5.23 or newer with saved sign-in | CLI discovery, shared authentication, native history, steering, permissions and backend replacement; prompt scenarios consume model usage |
| `cargo test -p caffold --lib voice -- --ignored --list` | repository root | Rust test toolchain | discover the voice live checks; a transcription check needs a Whisper model file or a provider API key and a speech recording, and the Grok key check needs only internet access |
| `cargo test -p caffold --lib decision_model::tests::live_ -- --ignored --test-threads=1` | repository root | TypeSafe and OpenAI API keys | the approval models' thresholds against the calibration cases, with provider usage; see [Approval model checks](#approval-model-checks) |
| `node --test docs/tests/*.test.mjs` | repository root | Node | documentation index, links, entrypoints, and this command index |
| `node --test scripts/tests/*.test.mjs distribution/site/tests/*.test.mjs` | repository root | Node, Git, Bash, jq, shasum | PR cache cleanup with a fake GitHub CLI, release versioning, notes, installer assembly and simulated GitHub and Worker publication |
| `desktop/macos/test-contracts` | repository root | Node, Bash, zip, unzip | macOS packaging, release, and installer contracts, from `desktop/macos/tests/` |
| `desktop/macos/test-runtime` | repository root | macOS, Xcode tools | Swift wrapper lifecycle and external stack capture |
| `desktop/macos/test-system-status` | repository root | macOS, Xcode tools | Swift system-status behavior |
| `desktop/macos/test-updater` | repository root | macOS, Xcode tools | Swift updater behavior |
| `distribution/linux/test-contracts` | repository root | Node | the Linux install script against a local release and stand-ins for systemd, the Linux packaging checks, and the Linux release workflows, from `distribution/linux/tests/` |

The macOS contracts verify shell scripts, workflow definitions, and
documentation. The portable installer tests use `zip` and `unzip` for their
stand-in for `ditto`. The packaging metadata and signed deployment-target
checks skip themselves outside macOS arm64. The Linux contracts run
the install script with checked-in stand-ins for `systemctl`, `loginctl`,
`curl`'s requests to the server, and the ELF tools, so they also run on any
platform. Building and checking a real Linux archive needs Linux; see
[Release Process](../operations/release.md#linux-archives), and
[Linux Local Install Check](linux-local-install.md) to build one and install it
in a virtual machine from a Mac.

Every test belongs to the thing it verifies. Owners outside the frontend
package keep their Node contracts in a `tests/` directory of their own and are
invoked by path: `docs/tests/` verifies the documentation, `scripts/tests/`
verifies the repository tooling, `desktop/macos/tests/` verifies the macOS
application, and `distribution/linux/tests/` verifies the Linux distribution. The frontend package keeps its own under
`frontend/tests/contracts/`.

The workspace has two Rust members, and each keeps its tests with it. The
server is `caffold/`, and `caffold/tests/` holds its Cargo integration tests
and the fixtures the backend shares: native-agent HTTP/process live suites,
the Codex protocol contract, and the stub Codex CLI that readiness tests and
the browser server both use. The
shared process runner is `runners/caffold/`, and `runners/caffold/tests/` holds
its own:
a suite driven by a stand-in agent, which is deterministic and spends no model
usage, and the opt-in live check above. `cargo test` from the repository root
covers every member, so neither needs its own job.

Code for one operating system compiles only there. The macOS update procedure
and its tests build on a Mac, where the macOS release job and local runs test
them; the Linux update procedure and its tests build on Linux, where Rust
Checks test them.

A test written in Node does not make it frontend material, and a contract on
the backend's own boundary belongs to the backend even when a different harness
would be easier.

Continuous integration follows the same ownership. Each pull-request job
names its owner and the kind of verification it performs.

| Job | Reusable workflow in `.github/workflows/` | Verifies |
| --- | --- | --- |
| Frontend Tests | `frontend-tests.yml` | TypeScript types, formatting and lints of `.ts` and `.css` files, colocated units, and frontend contracts |
| Frontend Localization Layout | `localization-layout.yml` | translated controls fit the available width |
| Documentation Contracts | `documentation-contracts.yml` | the documentation index, local links and test commands |
| Repository Tooling Tests | `repository-tooling-tests.yml` | PR cache cleanup, release versioning, notes and website publication |
| macOS Packaging Contracts | `macos-packaging-contracts.yml` | packaging, release, and installer definitions |
| Linux Packaging Contracts | `linux-packaging-contracts.yml` | the install script, the Linux packaging checks, and the Linux release definitions |
| Browser Tests / _project_ (_shard_/_total_) | `browser-tests.yml` | browser behavior across 17 Chromium and 2 WebKit shards |
| Rust Checks | `rust-checks.yml` | formatting, lints, and the Rust suites |

A failing check therefore names its owner without being opened. The contract
jobs read shell scripts, workflow definitions, and documentation rather than
running a macOS application, so `macOS Packaging Contracts` needs no macOS host
and runs on the ordinary Ubuntu runner, as `Linux Packaging Contracts` does.

Each owner keeps its `ubuntu-26.04` check in its own reusable workflow. CI uses
Node.js 26 LTS, matching the repository `.nvmrc`. `checks.yml` calls the
general checks. Localization Layout runs directly on every pull request so
changes to styles or fonts exercise the translated controls. `release.yml`
calls every shared check. Each workflow tests the caller's commit directly.

When a pull request from the same repository closes with or without a merge,
[`cleanup-closed-pr-caches.yml`](../../.github/workflows/cleanup-closed-pr-caches.yml)
deletes only caches scoped to `refs/pull/<number>/merge`. The job skips forks.

After all shared checks pass, `.github/workflows/macos-release.yml` prepares
the release in one macOS job. For a new release or release candidate it bumps
the version. Stable releases also finalize the reviewed notes and rerun the
documentation contracts after staging the new files. The job creates one
local commit, then runs Swift application tests, Rust
tests and lints, and the arm64 package build and verification. It uploads the
package before pushing the verified release commit, or only its tag for a
release candidate. Browser and other Ubuntu checks therefore run before the
version bump; macOS checks and packaging verify the final version.
`.github/workflows/linux-release.yml` then builds and verifies that release
commit for x86_64 and aarch64 in `manylinux_2_28` containers. It also runs on
a pull request that changes Linux packaging, the Cargo manifests or lockfile,
the backend's build script, or the Rust toolchain, because those can change
what the binaries ask of a Linux system.

The macOS workflow can also be dispatched manually from `main` to verify and
package that commit. Standalone runs, release `dry-run`, and `resume` do not
bump or push the version. Stable releases and `resume` also verify the
website input in the macOS job. The Release entrypoint publishes to GitHub,
Homebrew and the website in order. A contract follows reusable
workflow calls to ensure every suite still runs where it can run.

Focused Node unit tests live beside their owning frontend module as
`name.test.js`. They may import that module directly, but must not require
test-only exports from a public entry point. Production ownership scans, the
static import graph, the Rust asset table, and the service-worker shell
inventory exclude colocated `*.test.js` files.

Contracts that compare multiple production owners belong to the owner they
verify. Frontend policy, asset, layout, and browser-infrastructure contracts
live in `frontend/tests/contracts/`, beside the Playwright configuration, its
Node support modules, and the browser suites under `frontend/tests/e2e/` and
`frontend/tests/live/`.

Run an individual contract directly with `node --test` while iterating. A
cross-cutting frontend or release change should run every affected boundary
rather than relying on `test:e2e` alone.

## Upstream font presets

Run `npm run test:font-presets` in `frontend/` with network access to the
upstream projects. The browser installs the complete catalog on an isolated
Caffold host and measures the Powerline and icon glyphs in its Nerd Font faces.

## Browser tests

```sh
npm run test:e2e
```

Each regular Playwright invocation selects an available loopback port, starts
its own Caffold server with `reuseExistingServer: false`, and uses isolated
fixture data. It runs the desktop, foldable, and phone viewport projects, the
server-changes and server-steady projects, and the webkit project. Its Codex
responses are
deterministic fixtures, so it does not prove compatibility with the installed
Codex app-server. Set `CAFFOLD_E2E_PORT` to an available port only for
targeted diagnostics; an occupied override fails instead of attaching to that
server.

Every browser test declares its viewport coverage with a Playwright tag; the
frontend review policy's
[Browser Test Ownership](../review/frontend.md#browser-test-ownership) section
decides which. `@server-changes` and `@server-steady` tests run once, in the
desktop browser. When touch-only behavior needs one touch viewport, use
foldable unless the phone's single-pane contract is relevant. A test that can
break by browser engine also carries `@webkit` beside a tag the desktop browser
runs, and the webkit project runs it once more in Playwright's WebKit at the
desktop viewport; install that browser locally with
`npx playwright install webkit`. Tags are Playwright test details, not title
suffixes, and a runtime project-name skip is not a coverage declaration.

Pull-request, `main`, and release checks run the browser suite in 19
independent Ubuntu jobs.
Playwright splits `desktop` and `phone` into four shards each, `foldable`,
`server-changes`, and `server-steady` into three each, and `webkit` into two.
Each job starts its own server, selects only its coverage tags and shard, and
uses one worker against its own fixture workspace. Every shard must pass
without retries and uploads its own failure artifacts. Tracing keeps the
existing `on-first-retry` setting, so ordinary runs with zero retries do not
record traces. For a targeted diagnostic run, enable tracing explicitly with
`--trace on`. The ordinary local command still runs the complete tagged suite in
one Playwright invocation.

Only the two WebKit shards install WebKit and its Linux dependencies. They
share a cache of Ubuntu `.deb` downloads keyed by distribution, architecture
and locked Playwright version. The key changes weekly and allows reuse of
earlier downloads. Both shards run `npx playwright install --with-deps webkit`.
APT checks restored files in `archives/partial/` against its package index
and fetches missing or changed packages. The index update and browser
download still need network access.

Test-server ports belong to individual Playwright runs, including runs in other
worktrees. Do not stop a process merely because it owns a port used by an older
test command; let Playwright shut down its own server, or retry a failed run.

For layout changes, inspect the generated screenshots under `test-results` and
exercise the relevant desktop, foldable, and phone projects. For fixture or
shared-state changes, compare normal parallel execution with `--workers=1`.

Foreground recovery changes require the adjacent unit tests, the owning
Playwright lifecycle spec, and, when platform signals are affected, the
installed-Android checks in `mobile-pwa-testing.md`. These are separate
unit, browser-integration, and platform evidence.

Application update changes require the `update` module's Rust tests and
`desktop/macos/test-updater`. A change to how `caffold update` calls Homebrew or
replaces, starts, or restores the app also requires the Homebrew checks in
`app-update-testing.md` before it merges.

PWA build-handoff changes require the adjacent unit tests,
`frontend/tests/contracts/service-worker.test.mjs`, and
`frontend/tests/e2e/app-shell-update.spec.js`. The loopback lifecycle server provides
real Chromium service-worker replacement coverage. Its core recovery case keeps
an old document alive after the target controller takes over, drops the first
navigation, verifies that page resume does not repeat it automatically, and
checks that **Try again** replaces the document on the next explicit request.
A fresh page reconstructs update availability from browser and server state.

The loopback test arms its exact waiting worker through a fixture-only
`MessageChannel` and waits for that worker to acknowledge the production
activation request. It then
uses `ServiceWorker.stopAllWorkers` inside the isolated browser context to clear
the active worker's internal pending-event boundary without waiting for CDP
version events. It rearms the page's original waiting worker, verifies its build
ID again, and invokes `skipWaiting()` in that build's Playwright service-worker
runtime without another extendable message event. CDP does not select or
activate the waiting worker. Activation completion is the page's original
worker object's `statechange`. The gate records every boundary so the
waiting-to-active edge does not infer progress from scheduling latency or
registration-slot polling.

For a stalled cache lookup or a pending notification click, keep production
activation enabled. Once the wait ends, verify that the prepared worker
controls the tab, the tab reloads once and **Copy diagnostics** includes the
delay. The notification test simulates the click and `openWindow()`.
Use the [Web Push smoke test](mobile-pwa-testing.md#web-push-smoke-test)
to verify that tapping a system notification opens the intended Task.

Report unit, complete-shell inventory, deterministic browser, and real-browser
evidence separately.

### Browser Use

With the public `playwright-cli` executable on the host PATH and Chrome
(macOS) or Playwright Chromium (Linux) installed, run the single-tab viewer
against actual browsers from the repository root:

```sh
cargo test -p caffold --lib --test browser_settings public_cli_ -- --ignored --test-threads=1
```

These cases use isolated profiles and loopback sites. They check installation
readiness, independent Task selections, profile reuse and deletion while a Task
is attached. They also check that viewing an empty browser creates no tabs
and explicitly preparing that profile opens one.
The viewer follows tab changes while a pending password request stays bound
to its original document. Tests cover password fields, fixed numeric keypads and an
HTTP submission whose result reaches the original Task through a simulated
Codex driver.

The frontend cases in `frontend/tests/e2e/tasks/browser.spec.js` exercise
Task details and the floating conversation while the stream stays connected.
They check that incoming requests leave the draft focused, an input link
opens the form and **Later** survives reconnection. They cover both arrival
orders of the submission response and stream updates. The login fixture moves from an
account site to a home page on a different origin. The test checks that the
open viewer follows it and Back returns to the Task. The agent-message
cases cover the localized result and the original English prompt.
`frontend/tests/e2e/settings-browser-use.spec.js` checks settings changes,
including a successful save or deletion followed by a failed refresh.

### Shared browser fixtures

[caffold-website](https://github.com/caffold/caffold-website) runs its own
capture scenarios against a pinned Caffold checkout. Its site and video tools
import helpers from `frontend/tests/e2e/support/`, including `manual-fixture.js`.
Check those callers before moving or changing a shared helper.

## GitHub Copilot CLI integration

Run `cargo test -p caffold copilot` for SDK message identity, usage, approval scopes and task-bound MCP discovery. The Copilot Settings browser tests check account switching, finite and unlimited allowances, the CLI path, and the ordered model list on wide and narrow panels. They also cover the GitHub Status link, keyboard confirmation, leaving and returning during a restart, and runner polling without another quota read.

For a live smoke test, point a development server at an empty Git checkout and a separate data directory. Open **Settings → GitHub Copilot**, create a Task with an available model, and send a short prompt. Record the returned user message ID. Restart the backend using the same port and data directory, then reopen the Task and check the original input and response. A synthetic model can hold a second Task at a tool approval to check that the original request remains answerable through the same runner.

With the installed Copilot CLI and its existing GitHub login, run the HTTP
integration tests below. They use temporary native storage. Check that the
account probe leaves no saved conversation or running Task runner. One test replaces
the backend and archives, restores and deletes the same named Task. The fork
test previews a native session, creates an independent child and checks that
the parent can stay archived while serving as a fork source. The runtime
restart test checks the runner PID and session count before and after the
restart and reads the original Task history. These tests use empty
conversations and run without inference.

To check an explicit runner restart during work, hold one response and one
tool approval in two Tasks against a local model fixture. Confirm **Restart
runtime** in Settings. Check that both turns end, the old approval can no
longer be answered, and each Task accepts a new prompt in its original native
session.

```sh
cargo test -p caffold --test copilot_live -- --ignored
```

## Codex compatibility and live tests

To verify status against an already running daemon without starting, restarting,
or updating it, run:

```sh
cargo test -p caffold --lib agent::codex::tests::live_status_reads_the_current_daemon_versions -- --ignored --exact
```

This opens a temporary proxy connection and reads status and version facts. It
creates no thread or turn and consumes no model usage.

The installed CLI compatibility check does not authenticate or start a Codex
session and does not consume model usage:

```sh
cargo test --test codex_protocol -- --ignored
```

It runs `codex app-server generate-ts --experimental` and verifies the schema
contract required by Caffold. The command requires a supported Codex CLI on the
local executable search path.

The browser task loop uses a real authenticated Codex installation and consumes
model usage:

```sh
npm run test:codex-live
```

The browser run prints a usage summary and writes
`test-results/codex-live-usage.json`. Per-test and per-model token breakdowns
come from the final cumulative `thread/tokenUsage/updated` notification for
each thread. The report also snapshots account lifetime tokens and both the
overall and named model rate-limit windows before and after the suite.

Model-backed Codex live checks use explicit models with `low` reasoning effort,
except the browser Task-naming scenario, which uses `high`. The browser Task,
Task-naming, Fast-mode, and multimodal scenarios use `gpt-6-luna`. Rust
reconnect, reply streaming, and MCP replacement/restart checks also use
`gpt-6-luna`. The browser current-plan scenario and Rust clarification and MCP
approval checks use `gpt-6.2-sol`.

Rate-limit `usedPercent` values have integer resolution, so a non-zero live run
can legitimately report a `0pp` change. Account snapshots can also include
other Codex activity on the same subscription during the run; use the thread
token totals when the live suite itself must be isolated precisely.

By default each invocation selects an available loopback port and starts an
isolated server with runtime files below `target/`. The fixture registers a
browser on that server through its host key and keeps the session in the
temporary data directory. The test creates real Codex threads and archives the threads it records during teardown. It is serialized
and separate from the deterministic browser suite. `CAFFOLD_LIVE_PORT` pins an
available local port for diagnostics. `CAFFOLD_LIVE_URL` and `CAFFOLD_LIVE_CWD`
are advanced overrides. When supplying a URL, set `CAFFOLD_LIVE_STORAGE_STATE`
to a private Playwright storage state file for a device registered on that
test server. Keep session files and traces private. Use a dedicated test
installation and keep the installed application's data directory separate.

Use `node scripts/dev/probe-codex-app-server.mjs THREAD_ID` for an explicit
maintainer probe of resume/read/page latency and payload size. The probe does
not send a prompt, but it does resume the supplied thread through a temporary
app-server connection.

Codex backend live checks are ignored by the ordinary Rust run and live beside
the modules they verify. List them without starting a provider or using a model:

```sh
cargo test -p caffold --lib codex -- --ignored --list
```

Replace `TEST_NAME` with a full name from that list to run one check:

```sh
cargo test -p caffold --lib TEST_NAME -- --ignored --exact
```

The selected test's `#[ignore]` reason and setup define its installation,
authentication, configuration, and process requirements. Checks that submit
model turns consume usage; protocol and empty-thread checks that submit no
turns do not. Scenario details and assertions stay in the owning test code.
Backend checks provide evidence for their integration boundary; the browser
suite verifies the user-facing Task loop.

## Claude compatibility and live tests

The runner's deterministic suite uses a stand-in process and spends no model
usage. Its ignored live check verifies the one boundary a stand-in cannot:
whether the installed Claude CLI redelivers an unanswered permission request
after the client reattaches.

```sh
cargo test -p caffold-runner --test live -- --ignored
```

The backend live suite drives the shipped Caffold server and runner against an
authenticated Claude CLI:

```sh
cargo test -p caffold --test claude_live -- --ignored --test-threads=1
```

It covers Task execution and approvals, transcript recovery, backend
replacement during a turn, stale-child cleanup after a runner is killed,
Caffold-served tools, managed-worktree movement, and installation status. It
spends model usage and is serialized because the scenarios share the installed
account and exercise process-start ordering. Re-run it when changing the
minimum Claude version, protocol reader, runner lifecycle, approval mapping, or
served tools.

For HTTP MCP changes run `cargo test -p caffold --lib claude` and
`cargo test -p caffold --lib http_mcp` first. Exercise
[Claude startup and recovery](../architecture/agent-runtimes.md#claude-lifecycle)
with a disposable home, data directory, repository, runner and loopback port.
Use a local scripted model for fault injection. Check the tool schemas in the
first model request with tool search enabled. Record unexpected approvals
before any test helper can answer them.

Separate an absent listener, a lost response after acceptance and a stalled
response. Record each HTTP request and compare the tool result in the next
model request with the receiving test Bot's history. Send a distinct message
in the same session after recovery. Require one receipt for the accepted
message and one for the new message. Exclude private control frames and
authentication headers from diagnostics. A scripted model exercises the
transport only. Use the live suite for the model's own first-turn decisions.

## Grok checks

The Grok driver keeps its deterministic suite inline, beside the code it
verifies, and plays the leader from answers recorded from `grok 1.0.30`; the
recordings live under `caffold/src/agent/grok/fixtures/`. The browser suite
serves `/api/grok/status` from a fixture. To check the installed CLI manually,
run `caffold serve` against a throwaway directory and open **Settings → Grok**
and a Grok Task. This starts Caffold's Grok leader on
`~/.grok/leader-caffold.sock` and leaves it running.

## Goose ACP compatibility

Build the test server and its sibling runner from the repository root.
For a separate target directory, such as an instrumented build, set
`CAFFOLD_RUNNER` to the absolute path of the built `caffold-runner`.
The regular HTTP cases use a Python 3 fixture with disposable SQLite data.
The ignored cases need Goose CLI 1.64.0 or later. Each uses a private profile,
a loopback Ollama fixture and the actual Caffold MCP endpoint. They verify
candidate effort choices before a prompt, saved effort after a restart,
native session names, command reports, one-time approval across server
replacement and a fork that reloads its history and renames only the child
through MCP. Run them with an isolated CLI environment. They do not test a
paid provider or real local inference.

```sh
cargo build -p caffold -p caffold-runner
cargo test -p caffold --test goose_acp
CAFFOLD_TEST_GOOSE="$(command -v goose)" cargo test -p caffold --test goose_acp goose_live -- --ignored
(cd frontend && npm run test:e2e -- settings-goose.spec.js tasks/model-picker.spec.js tasks/composer-commands.spec.js)
```

## Antigravity compatibility and live tests

The deterministic suite covers native record fixtures, CLI discovery, ACP input
and approval state, runner replay, model options and structured quota reports. Browser cases
are `settings-antigravity.spec.js` and `tasks/antigravity-input.spec.js`.

On a Mac with the CLI installed and signed in, build both shipped binaries before the
opt-in public HTTP checks:

```sh
cargo build -p caffold -p caffold-runner
cargo test -p caffold --test antigravity_live cli_ -- --ignored --nocapture --test-threads=1
```

The catalog scenario uses saved CLI authentication, reads model choices and
the `agy usage --json` quota report, and creates/archives/restores/deletes an empty Task.
It replaces the AGY runner over HTTP, checks process isolation and preserved
authentication, and reopens the same native conversation. Prompt scenarios use
explicit Gemini Flash with low effort. They cover native permissions, multiple
steering inputs, cancellation, bypass entry/exit and backend replacement against
one exact native ID. The Fork scenarios exercise Task-based and native-ID
creation, inherited history, and the child's Task-bound MCP. The checks use
context reported by the native session and preserve an unknown value when
there is no report. A separate empty-HOME scenario checks
the native authentication-required error without starting OAuth. The test
launcher isolates native conversation files while the authenticated scenarios
use the CLI's real HOME for saved sign-in. None signs out or copies credentials.
Complete sign-in in the CLI before running them.
Each test reports its temporary evidence directory and retains bindings on
failure so cleanup can use exact native IDs. A passing deterministic suite does
not establish these installed CLI, account or native runtime boundaries.

## Voice provider checks

For Voice Chat, run `cargo test -p caffold --lib '::calls::'` at the root
and `npm run test:e2e -- voice-chat.spec.js bots.spec.js --workers=1` in
`frontend/`. The call tests use a loopback speech service, a simulated Bot,
synthetic PCM and browser fixtures. Hold the Bot's preparation response and
verify that the greeting and audio in both directions arrive first. Check
the opening excerpt against direct chat and retained speech for the selected
Bot. Check that a late supplement adds background once without requesting
speech. A live check still needs to confirm how a provider uses that context.

Exercise Google setup and audio with binary JSON as well as text. Keep
an approval under review and check when it becomes visible to a call.
Offer only a stop decision and check that the same call hears one notice.
In Recent calls, split one day across the 50-call boundary. Retry a failed
page and add a record during deletion confirmation. Verify that it remains.
Start and cancel dictation during a call and check both the microphone
and playback gain after changing mute manually.

Check microphone denial and audio setup
failure before dialing. A hidden-page test pauses the player independently
of the audio context and checks both directions on the same socket.
Chromium tests select the Android path with a test user agent. They
check decoded Opus output, microphone isolation, live seeking, interruption,
release and fallback when the media buffer fails.
Wake lock tests control when the browser grants or denies a request.
Picture-in-Picture tests use a real canvas stream and control the browser's
entry and exit events, including a grant after hangup. Check that the
16:9 video centers the Bot's full name when it fits and shortens longer
names without splitting an emoji. Compare the incoming voice bars and
outgoing microphone color separately and together. Check that the call
continues after closing the window or a failed entry.

Exercise preview caching with a temporary data directory and a loopback
provider. Request the same sample after recreating the server state and
after deleting the file. Expect one generation, one reuse and a second
generation. Interrupt a stream and verify that it leaves no partial sample.
Reopen the dialer with a changed prompt hash for one language and verify
that other languages still reuse their samples.

On iPad, compare a Safari tab and the installed Home Screen app. With
silent mode both on and off, play and stop a preview, then start a call.
Verify microphone input before opening Picture-in-Picture, after unmuting
and after resuming. When WebKit reports that the playing video is
unsupported, check that the button and its hint are absent. When supported,
check that one tap opens the window. Close details before and after entry
and verify which video tracks remain live. Check incoming speech and microphone transmission
separately before leaving the app, on the home screen and after returning.
Check the initial dialog outline and tab focus with a keyboard.

On a phone, leave the calling page visible past the screen timeout, then
pause or end the call and check that the screen can sleep again.
Open Picture-in-Picture from call details and return to the home screen.
Compare the system window with the 16:9 video. Check for stretched text
and icons, including with a long Bot name. After 30 seconds, ask a fresh
question. Check that the elapsed time advances, the microphone changes
color and the Bot answers the new question.
Close the floating window and check that the call continues.
Check that the volume keys change the loudness of the Bot on
the earpiece and speakerphone. Check both directions separately after
switching to the home screen and locking the screen, including during a long
reply. Check the media controls, interrupt the Bot and confirm that
buffered speech stops. The fixtures cannot verify OS background execution, physical
audio devices, provider billing or an installed agent's transcript access.

The voice input suite keeps its deterministic tests inline and answers OpenAI,
Gemini, and Grok requests from local stand-in servers, so it needs no model
file, API key, or internet access. Its ignored live checks verify what a
stand-in cannot. The transcription checks use a 16 kHz mono 16-bit PCM WAV
recording that contains speech:

```sh
CAFFOLD_WHISPER_MODEL=/path/to/ggml-large-v3-turbo.bin CAFFOLD_WHISPER_WAV=/path/to/speech.wav \
  cargo test -p caffold --lib live_pinned_model_transcribes_a_real_wav -- --ignored
CAFFOLD_OPENAI_API_KEY=... CAFFOLD_VOICE_WAV=/path/to/speech.wav \
  cargo test -p caffold --lib live_openai_transcribes_a_real_wav -- --ignored
CAFFOLD_GEMINI_API_KEY=... CAFFOLD_VOICE_WAV=/path/to/speech.wav \
  cargo test -p caffold --lib live_gemini_transcribes_a_real_wav -- --ignored
CAFFOLD_GROK_API_KEY=... CAFFOLD_VOICE_WAV=/path/to/speech.wav \
  cargo test -p caffold --lib live_grok_transcribes_a_real_wav -- --ignored
```

The OpenAI, Gemini, and Grok checks send the recording to that provider and
spend the key's account usage.

One more check needs only internet access. It sends xAI a key that does not
exist and confirms that Caffold reads the answer as a rejected key:

```sh
cargo test -p caffold --lib live_grok_rejects_an_incorrect_key -- --ignored
```

## Approval model checks

The approval model suite answers TypeSafe and OpenAI requests from local
stand-in servers, so it needs no API key. Its ignored live checks ask a real
model the calibration cases in
[`ask.md`](../../caffold/src/app/decision_model/fixtures/calibration/ask.md),
one check for each provider, and fail when the provider's threshold would allow
a request answered `yes`, one a person must see. Each case is asked once. Run
them when a provider or a model is added, when a model version changes, and
when the question's wording or the state sent with it changes:

```sh
CAFFOLD_TYPESAFE_API_KEY=... CAFFOLD_OPENAI_API_KEY=... \
  CAFFOLD_CALIBRATION_REPORTS=/path/to/reports \
  cargo test -p caffold --lib decision_model::tests::live_ -- --ignored --test-threads=1
```

Each check asks every case and spends that provider's usage.
`CAFFOLD_CALIBRATION_REPORTS` is optional; when it names a directory, each
check writes `<provider>-ask.md` there. A report lists the cases that fail the
check, then the cases that cost the person a question, then every case in the
case file's groups, with the reading and the verdict. A single check runs by
its name, such as `live_openai_holds_its_ask_threshold`.

The case file starts with the question and the baseline its answers follow.
A case lists only what differs from that baseline, its expected answer, and
why; keep only cases whose answer is not in doubt.

## macOS application tests

`desktop/macos/` owns its own tests. Their sources live in
`desktop/macos/tests/`, beside the production Swift they compile against.

The Swift programs require macOS and the Xcode command-line tools:

```sh
desktop/macos/test-runtime
desktop/macos/test-system-status
desktop/macos/test-updater
```

Each compiles the production wrapper source together with its test program. The
runtime test verifies owned-child shutdown and real stack capture during HTTP
failure. It requires local sockets and permission for `/usr/bin/sample` to
inspect disposable children.

Run the packaging, release, and local-install contracts with Node, Bash,
`zip` and `unzip` available.

```sh
desktop/macos/test-contracts
```

The local-install contract uses controlled fake system tools to verify that an
orphaned bundled server blocks replacement and that rollback stops a failed
runtime before restoring the backup. It exercises retention and retries with
temporary apps. The macOS Rust update tests also archive and restore a signed
fixture with the system tools.

When changing the application wrapper, process lifecycle, packaging, updater,
or installer, also run:

```sh
desktop/macos/package-app build
```

An actual replacement of `/Applications/Caffold Server.app` is direct runtime
validation, not an automated test. Perform it only when the change needs user
review in the installed application, then verify the expected build ID and port
owner as described in the macOS development guide.

## Muse Code integration

Run `cargo test -p caffold muse` for the driver and
`cargo test -p caffold --test muse_msp` for the HTTP and process boundary.
The scripted peer uses Node and an isolated data directory. It covers
context reports, interrupted and failed turns across history pages, output
reads split inside a character and live background work. Catalog tests use
the Task's signed HTTP endpoint and exercise refused releases, incomplete
inventories and retries. The peer needs neither a Muse installation nor
credentials. The Muse Settings browser scenarios use synthetic account
and usage data.

With Muse Code 1.4.28 or a compatible 1.x CLI on `PATH`, run these commands
from the repository root. The first checks both generated schemas. The
second uses a disposable daemon, a local model endpoint and a process-local
test key. It checks a running model call and a pending approval across
graceful and forced backend replacements. The catalog case marks a binding
stale, sends a prompt before opening the Task and checks the native session,
visible history and a real HTTP tool call. Other cases cover Task identity,
independent forks, deletion under lock, a daemon restart, worktree
continuation, handoff while a tool is running and after it finishes, and
protection of uncommitted changes.
The external fork case uses `muse exec --provider echo` to create a session
outside Caffold. It checks read-only preview, refusal without workspace trust,
retry on a trusted test daemon, a follow-up turn and deletion of the child.

```sh
cargo test -p caffold --test muse_protocol -- --ignored
cargo test -p caffold --test muse_live -- --ignored --skip a_single_live --test-threads=1
```

The remaining case uses the host's Muse login and can incur a model charge.
Run it only with an account that can use Ember 1.1. It compares Settings
and the composer, selects `muse-ember-1.1` with `medium` reasoning through the
Task API and submits one prompt. After replacing Caffold it approves only
the Task rename, then checks the title, model, reasoning level, original turn
and single user message.

```sh
cargo test -p caffold --test muse_live a_single_live -- --ignored --test-threads=1
```
