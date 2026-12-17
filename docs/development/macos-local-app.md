# macOS Local Application Development

This runbook replaces `/Applications/Caffold Server.app` with a locally built
bundle for development review. It is distinct from the
[release process](../operations/release.md) and never replaces the
application's Redb data.

Replacement restarts the macOS wrapper and its bundled Caffold backend. It
closes only Caffold's disposable Codex proxy connection; the persistent Codex
app-server daemon and its active turns continue while the new backend
reconnects. The standalone agent runners retain their Task processes for the
new backend to reattach.

## Install a local build

From the repository root, after `npm ci` in `frontend/`; the backend embeds
Lit from `frontend/node_modules` and runs Node.js to build the frontend's
TypeScript modules:

```sh
desktop/macos/install-local
```

The installer:

1. cleans Caffold's release build metadata and builds in a private directory
   beside the target, under an exclusive local installation lock;
2. validates the backend and runner executables, plist, and code
   signature;
3. stages the bundle next to the installation target;
4. asks the installed application to quit;
5. waits for the wrapper, its bundled `caffold` server, and the configured port
   listener to disappear;
6. backs up the previous application and moves the staged bundle into place;
7. opens the new application and verifies `/api/health`, the expected commit in
   `buildId`, and the exact bundled server that owns the port;
8. requests path-specific LaunchServices removal for the build and retired
   app, verifies a ZIP of the backup, and rotates the backups;
9. removes this invocation's private build and staging directory.

Run the read-only shutdown preflight independently with:

```sh
desktop/macos/install-local --check-stopped
```

The preflight deliberately fails when the wrapper is gone but its bundled
server still exists, or when another process owns the configured port. The
Copilot runner keeps its Task adapters alive across backend replacement. If
the check fails, inspect the reported wrapper, backend and listener PIDs.

## Process shutdown contract

The macOS wrapper owns only the `Process` instance it starts. On quit or restart
it sends `SIGTERM`, waits up to five seconds, then sends `SIGKILL` only to that
exact still-running PID and waits another two seconds. It never discovers a
force-kill target by executable name, port, or database file.

Diagnostics collection can delay shutdown before these signals; see the
[process model](../architecture/overview.md#process-model).

The installer does not force-kill the installed runtime because it cannot prove
that runtime's in-memory ownership. If the wrapper, bundled server, or listener
remains after the deadline, replacement stops before moving the installed app.
Inspect the reported PIDs, commands, listener, and Redb file descriptors before
manual recovery.

Restart the bundled server from `Restart Server` in the menu bar. Without the
menu bar, quit the application, wait for the wrapper and its server to exit,
then open it again:

```sh
osascript -e 'tell application id "io.panarch.caffold.server" to quit'
open -a "/Applications/Caffold Server.app"
```

That restarts the wrapper as well. Do not stop the server process directly. The
wrapper is then left without a server it owns, and a replacement started
separately is reported as `External`, which disables `Restart Server` and
application updates until that server stops.

## Install artifacts and rollback

| Path | Contents | Retention |
| --- | --- | --- |
| `/Applications/Caffold Server.app` | installed application | one |
| `~/Library/Application Support/Caffold/install-backups` | replaced apps | ten newest |
| `~/Library/Application Support/Caffold/install-failures` | failed replacements | three newest |

The previous app stays ready to move back until the replacement passes all
startup checks. If startup fails, the installer stops the new runtime first.
It moves the failed app aside, restores the previous one, reopens it and
checks health and port ownership. If shutdown or recovery fails, inspect the
reported paths and processes before resuming. An installation error still
returns failure after a healthy rollback. Until startup or rollback succeeds,
the installer keeps the displaced bundle at a path ending in
`.app.recovering`. Later rotations leave these paths for manual recovery.

Retained files are `Caffold Server-YYYYMMDD-HHMMSS-NNN-COMMIT.app.zip`.
The local start time and three-digit sequence order installs, including
repeated installs within a second. The commit comes from the retired app's
plist. The installer counts older unnumbered names in the same window.
An app and its ZIP count once. The [Homebrew update procedure](../operations/release.md#on-macos)
owns a separate history.

Both paths use `app-archive.sh` for retained copies. It creates a ZIP with
`ditto`, extracts it in a private directory, compares the tree, requires
executable wrapper, server and runner files, and verifies the code
signature. Only then can it publish the ZIP and remove the original.
A retry verifies an existing ZIP against the original again. An open file,
a mapped executable or a process argument referring into the app prevents
removal. A runner can keep using a moved executable even while its command
line shows the installed path.

The installer selects the ten newest backups or three newest failures
before processing any copies. It verifies the current archive before
discarding older copies outside that window. Expired apps and ZIPs still
need safe paths and idle files. They require no compression, extraction or
signature check. A skipped copy can temporarily put retention over its
limit. The installer never removes another copy to compensate.

For a retention warning, keep the named copy. Check free space for the ZIP
and an extracted copy, signature errors and the processes below. A healthy
install stays installed. Independent copies still get processed. The next
rotation retries numbered apps still within the window. Resolve conflicting
app and ZIP pairs separately and preserve both versions.
After an abrupt interruption, inspect the target, backup and hidden
`.Caffold-install.*` and `.archive.*` directories before recovery. Remove an
empty `.Caffold Server.installing.lock` with `rmdir` only after confirming
the installer has exited. Never run a local replacement and a Homebrew
update together.

### Inventory existing copies (read only)

Run from the checkout under review. Repeat for each checkout identified by
`git worktree list`. Adjust the roots for custom installations.

```sh
support="$HOME/Library/Application Support/Caffold"
app="/Applications/Caffold Server.app"
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
git worktree list
ls -ld "$app" "$(command -v caffold)"
find "$PWD/target/caffold-server" "$support/install-backups" \
  "$support/install-failures" "$support/data/caffold-updates/attempts" \
  \( -name '*.app' -o -name '*.app.zip' -o -name '*.app.recovering' \) -print -prune
mdfind -name 'Caffold Server'
mdfind 'kMDItemCFBundleIdentifier == "io.panarch.caffold.server"'
mdfind 'kMDItemFSName == "Caffold Server*.app"c'
"$lsregister" -dump | grep -C 8 'io.panarch.caffold.server'
ps -axww -o pid=,command= | grep -E 'CaffoldServer|caffold(-runner)? '
lsof -nP -iTCP:5178 -sTCP:LISTEN
```

Compare full paths in each listing and the Spotlight UI separately. Record
missing roots and permission errors. Name, bundle ID and file-name queries
can differ. LaunchServices may still list vanished paths. A path's absence
from a search is insufficient evidence of deletion.

Keep the installed target, Homebrew links and their destinations, explicit
builds, other Tasks' worktrees, symlinks, database files and separate recovery
trees such as `v26-before-v27`. Treat build provenance as unknown until the
owner confirms it. For local backups consider only direct children matching
the timestamp and commit pattern. For update files, check the corresponding
`attempt.json`, `log.txt` and update lock. Set aside running, interrupted,
failed-recovery and ambiguous attempts for individual recovery review.

### Convert one approved copy

After reviewing the inventory, select a single retired app. Replace the
example path below. For custom local roots export the installer's
`CAFFOLD_SERVER_BACKUP_DIR` first. Check the physical parent, bundle identity, signature,
open files and every process argument that refers into it, including runner
and adapter commands. An empty `lsof` selection exits 1. Resolve diagnostic
errors before proceeding.

```sh
candidate="$support/install-backups/Caffold Server-YYYYMMDD-HHMMSS-COMMIT.app"
ls -ld "$candidate"
(cd "$(dirname "$candidate")" && pwd -P)
plutil -p "$candidate/Contents/Info.plist"
codesign --verify --deep --strict "$candidate"
lsof -nP +D "$candidate"
ps -axww -o pid=,command= | grep -F "$candidate/"
```

Only with approval and the candidate confirmed idle, unregister that exact
path and retire it. A LaunchServices error of `-10814` means the path already
lacks a registration. Investigate other errors.

```sh
"$lsregister" -u "$candidate"
/bin/bash desktop/macos/app-archive.sh --retire "$candidate"
```

For a stale registration alone, confirm its full path and bundle ID in the
dump, verify that the path is still absent and is not a link, then use only
the first command with that exact path. Avoid global resets and Spotlight
index changes. A legacy build in a checkout requires its owner's separate
review and explicit removal decision.

### Restore a ZIP

Choose a trusted local or update ZIP. Substitute its absolute path, then
extract into a fresh directory on the target volume. Inspect the root and
use its actual single app name. Confirm the expected commit and version.

```sh
archive="$candidate.zip"
restore="$(mktemp -d /Applications/.Caffold-restore.XXXXXX)"
ditto -x -k "$archive" "$restore"
ls -la "$restore"
restored="$restore/$(basename "$archive" .zip)"
plutil -p "$restored/Contents/Info.plist"
codesign --verify --deep --strict "$restored"
test -x "$restored/Contents/MacOS/CaffoldServer" &&
  test -x "$restored/Contents/Resources/caffold" &&
  test -x "$restored/Contents/Resources/caffold-runner"
```

After all checks pass and replacement is approved, quit the wrapper from its
menu. Check shutdown, preserve the installed app in the private directory
and move the selected copy into place. Run each step only on success. A
registration error of `-10814` on the retired path is harmless. Wait for
the server to start before checking health.

```sh
desktop/macos/install-local --check-stopped &&
  mv "$app" "$restore/previous.app" &&
  "$lsregister" -u "$restore/previous.app"
```

Confirm the previous app is in the restore directory before continuing.

```sh
test -d "$restore/previous.app" && test ! -e "$app" &&
  mv "$restored" "$app" &&
  "$lsregister" -f "$app" &&
  open "$app"
curl --retry 30 --retry-connrefused --retry-delay 1 -fsS http://127.0.0.1:5178/api/health
lsof -nP -iTCP:5178 -sTCP:LISTEN
ps -p "$(lsof -tiTCP:5178 -sTCP:LISTEN)" -o command=
```

Verify the build ID and the listening PID's full command. On failure, quit
and check shutdown again before moving the failed app aside and returning
`previous.app` to the installed path. Register, open and check the original
again. After successful recovery, retain the set-aside app under an unused
timestamp and commit name in the appropriate backup or failure directory,
then follow the conversion procedure. Keep the selected ZIP until verified.
Check database compatibility separately before launching an earlier version.

### Acceptance on the installed Mac

With separate approval, repeat the inventory before and after two local
replacements and the [Homebrew checks](app-update-testing.md), then after
logging out and back in and after rebooting. Compare actual files, each
search query, the UI, and registrations by path. Verify the installed app
owns the port and the Homebrew CLI link still resolves into it. Confirm
active Tasks reattach. Check for one installed bundle plus explicitly kept
or busy paths, successful ZIP restoration, and any registrations that return
after login. Record search results independently of filesystem counts.

## Data and path isolation

The installed app uses:

```text
~/Library/Application Support/Caffold/data
```

The installer replaces only the `.app` bundle. It does not copy, migrate, or
delete Redb data. Development servers and automated tests must use their own
port and temporary or `.caffold-dev` data directory.

The following overrides are available when validating a copy rather than the
canonical installation:

```sh
CAFFOLD_SERVER_APP_TARGET=/absolute/path/Caffold\ Server.app \
CAFFOLD_SERVER_BACKUP_DIR=/absolute/path/backups \
CAFFOLD_SERVER_PORT=18765 \
desktop/macos/install-local
```

Use `--skip-build` or `CAFFOLD_LOCAL_INSTALL_SKIP_BUILD=true` to install an
existing build. `CAFFOLD_SERVER_APP_SOURCE` selects an external input, defaulting
in skip mode to `target/caffold-server/Caffold Server.app`. The health check
expects the checkout's commit. Keep source, target and retention roots separate.

`CAFFOLD_SERVER_APP_TARGET` must be an absolute `.app` path. Failed bundles go
to an `install-failures` directory beside `CAFFOLD_SERVER_BACKUP_DIR`.
