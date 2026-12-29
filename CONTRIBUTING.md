# Contributing to Caffold

Caffold is developed with the same review-first workflow it provides. Keep a
change scoped, make its state ownership visible, run the checks that exercise
the changed boundary, and record what was and was not verified.

## Development environment

The supported contributor baseline is:

- the Rust toolchain pinned by `rust-toolchain.toml`;
- Node.js 26 LTS and npm;
- Git;
- CMake and the Xcode Command Line Tools on macOS, or CMake and a C and C++
  compiler on Linux;
- the authenticated standalone Codex CLI for Codex live work;
- an authenticated supported Claude Code CLI for Claude live work; and
- an authenticated Grok CLI for checking Grok against a real installation.

No agent is required for the deterministic unit, contract, or browser
suites. Install the one whose real runtime boundary you are changing; the
ignored live suites may consume that account's model usage.

On macOS:

```sh
brew install cmake
xcode-select --install
```

The npm package lives in `frontend/`, so JavaScript and browser commands run
from that directory while Rust commands stay at the repository root. The
server embeds Lit from `frontend/node_modules` and runs Node.js to build the
frontend's TypeScript modules, so run `npm ci` there before the first Cargo
build in a checkout or worktree, and keep Node.js on `PATH` while building. The
ordinary browser suite also needs Playwright's Chromium build:

```sh
cd frontend
npm ci
npx playwright install chromium
```

## Run a development server

Use a port and data directory distinct from the installed macOS application:

```sh
cargo run -- serve \
  --host 127.0.0.1 \
  --port 5177 \
  --root "$PWD" \
  --data-dir "$PWD/.caffold-dev" \
  --worktree-root "$PWD/.caffold-dev/worktrees"
```

In another terminal at the repository root, run
`target/debug/caffold auth pair --data-dir "$PWD/.caffold-dev"`. Enter the
key at [the development server](http://127.0.0.1:5177/) to register that
browser. Use the same data directory as the server so the key belongs to
this checkout.

The installed application normally owns port 5178 and stores data under
`~/Library/Application Support/Caffold/data`. Development servers, tests, and
live probes must not open that database. The development server keeps its
state under `.caffold-dev`. Remove that directory only when you no longer need
its task history or device registrations.

For private phone or PWA testing, follow
[Mobile and PWA testing](docs/development/mobile-pwa-testing.md). For a local
application-bundle replacement, follow
[macOS local application development](docs/development/macos-local-app.md).

## Change workflow

1. Start from a dedicated branch or worktree when the change should be isolated.
2. Read the [review policy](docs/review/policy.md) and the affected area
   policy before editing.
3. Keep required production code, ownership changes, tests, fixtures, and
   documentation together in the same change.
4. Run focused checks first, then the broader checks appropriate to the change.
5. Inspect `git diff --check` and the final diff before committing.
6. State direct runtime/browser validation separately from source inference or
   mocked tests.

Do not use the installed application data, a user's unrelated checkout, or an
external worktree as an automated-test fixture. A Caffold-managed worktree may
only be removed using its recorded ownership and safety checks.

## Verification

The short baseline for a Rust change is:

```sh
cargo fmt --check
cargo test
cargo clippy --all-targets -- -D warnings
```

Frontend and protocol changes have additional Node and Playwright suites.
macOS code has Swift and installer lifecycle checks under `desktop/macos/`, and
the Linux distribution has install script and packaging checks under
`distribution/linux/`.
Each suite is owned by the thing it verifies rather than by a single package
manifest, so the [testing guide](docs/development/testing.md) is the index of
what to run, where to run it from, and what it needs. It also covers the
live-test boundary and the coverage workflow.

## Documentation ownership

- [caffold-website](https://github.com/caffold/caffold-website) maintains the
  [user manual](https://caffold.dev/en/docs/) and its screenshots.
- `docs/product/` describes product behavior and direction. Unfinished behavior
  belongs in the roadmap rather than current workflow or surface documents.
- `docs/architecture/` defines implementation and source-of-truth boundaries.
- `docs/development/` contains reproducible contributor procedures.
- `docs/review/` contains repository-wide and area-specific review policy.
- `docs/operations/` contains maintainer procedures for supported artifacts.
- Machine-local runtime data and configuration, credentials, logs, PIDs, and
  generated output remain untracked.

These tracked documents are authoritative. When a supported workflow changes,
update its owning document and executable entrypoint in the same change.
