# Release Process

This document separates reversible local release preparation from public
distribution. Caffold ships an arm64 macOS menu bar app through Homebrew, and
x86_64 and aarch64 Linux archives that an install script installs for one user
as a systemd user service. Developer ID signing, Apple notarization, Intel Mac
builds, and Linux distribution packages (`.deb`, `.rpm`, a Homebrew Formula, or
a Nix package) are not supported. An installed Caffold updates only when
someone starts `caffold update`, which puts the previous version back when the
new one does not start; see [Application update lifecycle](#application-update-lifecycle).

## Version ownership

`caffold/Cargo.toml` is the application version source; `frontend/package.json` and the Caffold package entry in `Cargo.lock` must contain the same value. `scripts/bump-release-version.mjs` validates all three values before changing them. It increments a stable version by `major`, `minor`, or `patch`; with `--rc`, it writes the next [release candidate](#release-candidates) of that increment instead.

The manual Release workflow first runs the shared Ubuntu checks on the dispatch commit. For a new stable release or candidate, the macOS job creates one local `Release v<version>` commit. A release candidate changes only the three version files. A stable release also finalizes the [reviewed notes](#reviewed-release-notes) and updates the documentation index in that commit. After macOS verification and artifact upload succeed, a `release-*` job pushes it to `main` and an `rc-*` job pushes only its tag. Linux packaging and publication use the commit that macOS verified.

The app bundle uses:

- `CFBundleShortVersionString`: the application version
- `CFBundleVersion`: the build time in Unix epoch seconds
- `CaffoldBuildCommit`: the source commit, suffixed `-dirty` for an unclean tree
- `CaffoldBuildTimestamp`: the same build time as a local date and time
- the Rust build ID: the source commit plus its build timestamp

`CFBundleVersion` must never decrease between builds on one machine, because macOS resolves a bundle identifier partly by that value and one machine installs from several branches and worktrees. Commit depth is neither ordered nor unique across them; build time is. That value identifies a build for macOS only, so nothing derives it from a commit and no verification recomputes it.

## Local preparation

Run from a clean `main` worktree, after `npm ci` in `frontend/`; the backend
embeds Lit from `frontend/node_modules` and runs Node.js to build the
frontend's TypeScript modules:

```sh
desktop/macos/release --dry-run
```

The command performs no publication or repository mutation. Cargo may download locked dependencies when they are not already cached. The command:

1. rejects a dirty worktree, a non-`main` branch, a version mismatch, or a non-arm64 host;
2. builds the Rust backend and Claude runner with
   `cargo build --release --locked`;
3. builds and ad-hoc signs `Caffold Server.app`;
4. checks the bundle identifier, version, build number, source commit, build timestamp, and macOS 14 minimum;
5. checks that the Swift wrapper, Rust server, and shared runner contain arm64 code and require no newer than macOS 14;
6. verifies the bundle signature;
7. creates a versioned zip, extracts it into a temporary directory, and repeats the bundle checks on that copy;
8. writes and verifies a SHA-256 checksum beside the archive; and
9. confirms packaging did not change the source worktree.

The package builder sets the macOS 14 deployment target for Cargo and native
dependencies through `MACOSX_DEPLOYMENT_TARGET`, and passes an explicit arm64
macOS 14 target to Swift. Bundle and archive verification inspect the Mach-O
minimum OS of all three executables, independently of the bundle plist.

The output under `target/caffold-server` is generated build output. A
successful dry run is evidence that the current source can produce the release
artifact; it does not publish anything.

### Linux archives

On Linux, after `npm ci` in `frontend/`:

```sh
distribution/linux/package archive
```

The command builds the Rust backend and the runner with
`cargo build --release --locked`, packs `caffold` and `caffold-runner` into
`target/caffold-linux/Caffold-<version>-linux-<arch>.tar.gz` with a SHA-256
file beside it, and then checks that archive as
`distribution/linux/package verify-archive` does:

1. the checksum matches and the archive holds exactly the two binaries;
2. both are ELF executables for this machine's architecture, x86_64 or aarch64;
3. neither asks for a glibc symbol newer than `GLIBC_2.28` or a libstdc++
   symbol newer than `GLIBCXX_3.4.25`, and neither needs a shared library
   outside glibc, `libgcc_s`, and `libstdc++`; and
4. `caffold serve` from the archive answers `/api/health` with the expected
   version and a build ID that names the source commit.

The symbol ceilings are those of the `manylinux_2_28` image the release builds
in, so the archives run on every distribution with glibc 2.28 or later. A build
on a newer distribution can pass for its own machine and fail the ceilings.

## Reviewed release notes

Every new stable release, including a patch, needs a reviewed English draft in
`docs/releases/next.md`. Keep the draft on its review branch while the scope
changes. Before merging the notes PR, check the changes from the latest stable
tag through the intended `main` commit and verify any upgrade instructions.
If a patch intervenes, preserve the longer draft on its branch and review the
patch against the entire commit being shipped. Recheck the next draft against
the new stable tag afterwards.

- Set the first line to `# Caffold vX.Y.Z` using the exact target version.
  Include prose below it, even for a one-sentence patch. Start sections at
  level two. The workflow supplies the final Full changelog link.
- Add one inline link labeled `Next release` with the target `releases/next.md`
  to `docs/README.md`. Keep older version links in the index.
- Use absolute HTTPS URLs for non-image links.
- If the draft includes screenshots, capture them from fixtures and commit
  small WebP files under `docs/releases/assets/vX.Y.Z/` with `next.md`.
  Match the folder to the target version in the heading. Put each Markdown
  image on its own line with descriptive alt text and a path relative to
  `next.md`, such as `assets/v0.38.0/shared-board.webp`.
  The release workflow leaves the images in place.
- To preview a committed, versioned draft, run
  `node scripts/prepare-release-notes.mjs preview` from the repository root.
  This checks the draft and prints the publication Markdown without editing the
  checkout. Tag-based image and comparison URLs resolve after publication.

Confirm any changes merged since review before approving the workflow run.
The macOS job checks the previous application version against the latest stable
GitHub Release. It rejects a missing, empty or mistargeted draft, a conflicting
destination, or a missing or duplicate index link. It writes
`docs/releases/vX.Y.Z.md` with the comparison from the previous stable tag,
replaces the draft link and removes `next.md`. It checks the staged paths and
reruns the documentation contracts against the updated index before committing.

Publication reads the versioned document at the release SHA. The first line
supplies the GitHub title without its Markdown prefix. The remaining text goes
to `gh release create --notes-file` with image paths expanded to raw URLs at
the release tag. The repository document keeps its heading and relative paths.

## GitHub workflow

`.github/workflows/release.yml` exposes preparation, versioning, publication, and recovery through one manual `Release` workflow. Its required `action` input has eight unambiguous choices:

- `dry-run` verifies and packages the committed version. It checks a versioned draft if present and leaves the draft in place.
- `release-patch`, `release-minor`, and `release-major` increment the current version locally, verify that exact release commit, then push and publish it.
- `rc-patch`, `rc-minor`, and `rc-major` publish the next release candidate of that increment as a GitHub pre-release and leave `main`, the Homebrew Cask, and the website unchanged; see [Release candidates](#release-candidates).
- `resume` does not change the version. It recovers the stable version on `main` from its release commit and checks the website for that version again.

The Checks and Release entrypoints directly call the same owner workflows on
`ubuntu-26.04`. Each shared check uses Node.js 26 LTS, checks out the caller's
commit, and takes no release-specific inputs:

- `frontend-tests.yml`: frontend types, TypeScript formatting and lints, units, and contracts.
- `documentation-contracts.yml`: documentation contracts.
- `repository-tooling-tests.yml`: the PR cache cleanup contract, release versioning, notes, website inputs and simulated publication and recovery.
- `macos-packaging-contracts.yml`: portable packaging and installer contracts.
- `linux-packaging-contracts.yml`: the install script against a local release and stand-ins for systemd, the Linux packaging checks, and the Linux workflow definitions.
- `browser-tests.yml` runs four Playwright shards each for `desktop` and `phone`, three each for `foldable`, `server-changes`, and `server-steady`, and two for `webkit`. Each shard uses one worker and an isolated fixture workspace. Browser configuration and retry behavior match ordinary CI.
- `rust-checks.yml`: formatting, locked tests, and locked Clippy.

Only after every shared check succeeds does Release call `macos-release.yml`.
Native build and publication jobs use `macos-26` arm64 runners; the application
minimum remains macOS 14. This workflow keeps source preparation, native
verification, packaging, and source push in one macOS job:

1. requires `main`, checks out the dispatch commit with full history and no persisted credentials, and confirms that `main` still points to that commit;
2. for a new release or release candidate, bumps the three version files, rejects an already-used version, finalizes notes for stable releases and creates the release commit once locally;
3. for a stable release or `resume`, verifies the [website input](#website-publication) for this run, then runs packaging contracts, Swift application tests, and Rust formatting, tests, and Clippy on the selected source in every mode;
4. builds and verifies the macOS archive, uploads the zip and SHA-256 file and, for stable runs, passes the selected site files to the publication job. These artifacts expire after seven days.
5. for a new release, confirms the checked-out source is unchanged and `main` has not moved, then pushes the exact packaged commit to `main`; for a release candidate, confirms the source is unchanged and pushes only the version tag at that commit.

The release commit stays in that runner's worktree throughout; no Git bundle or restoration step is needed. The common browser and other Ubuntu tests cover the dispatch commit before the version bump. Native macOS tests and packaging cover the final version.

The macOS job has `contents: write` for its final source push. It configures Git push authentication only after tests, packaging, and artifact upload succeed, and never receives the Homebrew token. A failed or skipped common check prevents the job from starting. A failed macOS check, build, upload, or stale `main` check prevents the push and subsequent publication. A failure after a completed push to `main` can be recovered through `resume`.

After the macOS job, Release calls `linux-release.yml` with the macOS job's release commit. It builds that commit for x86_64 on an `ubuntu-24.04` runner and for aarch64 on an `ubuntu-24.04-arm` runner, each inside the `quay.io/pypa/manylinux_2_28_<arch>` container, runs `distribution/linux/package archive`, and uploads the archive and its SHA-256 file as seven-day artifacts. It has `contents: read` only. A failed Linux build leaves the macOS job's push in place: a stable release is recovered with `resume`, which rebuilds both platforms at the original release commit, and a release candidate by running the same `rc-*` action again, which takes the next number. The same workflow also runs on a pull request that changes `distribution/linux/`, the Linux workflows, the Cargo manifests or lockfile, the backend's build script, or the Rust toolchain, and by manual dispatch, so a change that alters what the binaries ask of a Linux system shows before it reaches `main`.

The `macOS Release` workflow also supports manual dispatch from `main`, with `action` restricted to `dry-run`. The input description explains that it runs macOS tests, packages the app, and uploads artifacts without changing the version, pushing source, or publishing. That run uses the dispatch commit and does not run browser tests. Release `dry-run` and `resume` also skip version changes and source push, but run all shared and macOS checks.

With `action: dry-run`, no publication job runs. The artifact is for inspecting the runner-built output and is not a stable distribution URL.

After macOS and Linux succeed, a `release-*` action or `resume` publishes to
GitHub, Homebrew and the website in order. A release candidate stops after
GitHub. The `publish_release` job uses `contents: write` for Caffold without
receiving the tap token. The `publish_homebrew` job uses the `release`
environment, keeps only `contents: read` for Caffold, and receives the
`HOMEBREW_TAP_TOKEN` environment secret, whose fine-grained access is limited
to `panarch/homebrew-tap`. These two jobs work through the following steps.

1. download and recheck the exact artifacts produced by the verification jobs: the macOS zip and the two Linux archives with their checksums;
2. create the version tag and GitHub Release with those six assets, or on `resume` verify the existing tag, download the already-published assets, revalidate the macOS archive's checksum, release version, bundle, architecture, and signature, and recheck both Linux archives against their checksums;
3. pass those canonical published assets to the Homebrew job, then render `Casks/caffold.rb` with their verified version and SHA-256;
4. create an unpublished local tap commit when the rendered Cask changed, register that exact commit with Homebrew, trust only the generated Caffold Cask, run Homebrew style and strict Cask audit, install the app and bundled CLI, check that quarantine was removed, and uninstall the smoke-test copy; and
5. push the already-verified tap commit only after the release and Homebrew installation checks pass.

### Website publication

To update the site between releases, set `readyFor` to the latest stable GitHub
Release tag, wait for Website CI and run [Website Release](../../.github/workflows/website-release.yml)
from `main`. The installer comes from that tag.

After Homebrew, `release-*` and `resume` call the same workflow with the
commit and website build already verified by macOS.

For both paths, the preparation script from the product dispatch commit reads
[website main](https://github.com/caffold/caffold-website) once, including on
`resume` after checkout of an older release.
At that SHA, `caffold.lock.json` must declare the target `vX.Y.Z` in `readyFor`.
The capture commit is independent. The latest Website CI run on that SHA must
have succeeded and produced an unexpired `website-dist`.
Actions downloads that artifact by ID, checks its digest and saves the
contents of `dist/` for this run. If it expired, commit the reviewed website
with the same `readyFor` on website main, wait for CI and retry.

The selected release commit supplies [the site release script](../../distribution/site/release.mjs)
for assembly and publication. It adds only `_headers` and `distribution/linux/install.sh`
from that commit.
It checks installer bytes and shell syntax, uploads a version of the existing
`caffold` Worker and switches traffic once if the active deployment is unchanged.
Older tabs may need a refresh.

Configure production in `caffold/caffold` before the first release.

- Set the repository Actions secret `WEBSITE_READ_TOKEN` with Contents read and
  [Actions read](https://docs.github.com/en/rest/actions/artifacts) on the website repository.
- Set the variable `CLOUDFLARE_ACCOUNT_ID` and secret `CLOUDFLARE_API_TOKEN`
  in the `website-production` environment. Confirm [Worker Editor](https://developers.cloudflare.com/workers/authorization/workers/)
  access to the existing Worker for listing deployments, uploading versions and
  switching traffic. Protect the environment for main and arrange first approval.
- Confirm the `caffold.dev` domain and static assets settings. Disable competing
  production builds, drain the queue and coordinate dashboard changes. The
  deployment check cannot lock other writers out during the switch.

### Retrying a stable release

Check whether the `Release v<version>` commit reached `main` before retrying.
`resume` selects the unique first-parent commit with that subject for the
current version, even if other work has landed since. A conflicting tag or
ambiguous commit stops recovery. A separate dispatch can use a different
verified website build for the same version.

| Last completed step | Recovery |
| --- | --- |
| The version commit is still local to the runner | Fix the failure and repeat the same `release-*` action. The draft is still on `main`. |
| The version commit reached `main` | Run `resume`. It rebuilds the committed version and uses its finalized notes. An existing unpublished tag must point to the selected commit. |
| GitHub published the release, even if the runner lost the response | Run `resume`. It checks the tag and published assets, then continues to Homebrew and the site. Later edits to the release text or the next draft do not block recovery. |
| Website publication failed | Inspect Worker traffic and the deployment message (`caffold/<release SHA>/<website artifact ID>`). Retry the site job while the run’s files remain available. An already live deployment is skipped. Stop for review if another deployment intervened or traffic is split. Run `Website Release` to select website main again for the latest stable release. No automatic rollback runs. |

If GitHub still shows a draft after an interrupted upload, inspect it and
resolve the incomplete upload before running `resume`. A failed lookup or a
conflicting tag stops the workflow. It never overwrites a published release.

## Release candidates

Candidates leave `next.md` and its index entry in place. GitHub generates
their notes from the latest stable release for the first candidate and from
the previous candidate thereafter. The notes open with the Linux install
command using the candidate's own tag, `curl -fsSL https://raw.githubusercontent.com/caffold/caffold/v<version>/distribution/linux/install.sh | sh -s -- --version <version>`.

A release candidate publishes a build for testing from its GitHub Release page without offering it to installed apps. `rc-patch`, `rc-minor`, and `rc-major` take the next patch, minor, or major version after the stable version on `main` and number each candidate one past the highest existing `v<version>-rc.<n>` tag, starting from 1. From `0.22.2`, `rc-minor` publishes `0.23.0-rc.1`; running it again after more changes reach `main` publishes `0.23.0-rc.2`, and `release-minor` later publishes `0.23.0`.

A candidate goes through the same shared checks, macOS and Linux verification, and packaging as a release. The macOS job then pushes only the tag at its `Release v<version>-rc.<n>` commit, which the Linux job builds, so `main` keeps the stable version the next action starts from. `publish_release` marks the GitHub Release as a pre-release, and neither `publish_homebrew` nor `publish_site` runs. The Cask therefore stays at the stable version, and the menu-bar app and server, which ask GitHub for the latest stable release, offer no candidate as an update.

To test a candidate on a Mac, download its archive and checksum from the pre-release page. On Linux, run the install command at the top of its notes. `resume` reconciles only the stable version on `main`; when a candidate run fails, run the same action again, which takes the next number once the failed run's tag exists.

## Public release transaction

Public distribution is a separately approved operation. Once started, the following steps stay together because the GitHub asset and Homebrew Cask share one immutable version, URL, and checksum:

1. confirm the reviewed source is pushed and `origin/main` is the current commit;
2. manually run `Release` with the intended `release-patch`, `release-minor`, or `release-major` action, or use `resume` after a partial failure;
3. confirm the workflow produced the version tag, GitHub Release assets, and matching `Casks/caffold.rb` commit in `panarch/homebrew-tap`, and that `https://caffold.dev` serves the verified website and installer;
4. confirm the tap's own `Homebrew audit` workflow passed;
5. install with `brew install --cask panarch/tap/caffold` on the target Mac;
6. launch the installed app and verify `/api/health`, the build ID, agent
   status for the installed CLIs, the bundled Claude runner, the Caffold CLI
   link, and existing Caffold data;
7. on a Linux host, run `curl -fsSL https://caffold.dev/install.sh | sh` and verify `/api/health`, the build ID, `systemctl --user status caffold`, agent status for the installed CLIs, the runner beside `caffold`, the `~/.local/bin/caffold` link, and existing Caffold data; and
8. confirm the user-facing Homebrew command and install script still match the tested installation paths and record the release as verified only after both smoke tests pass.

Published version tags and assets are not overwritten. If installation reveals a defect, fix it in source and release the next patch version. An update that the installed version cannot complete reaches its users only through a reinstall: on Linux, running the install script again installs the newest release over the current one.

## Application update lifecycle

`caffold update` installs the newest stable release while the current version keeps running, restarts Caffold on it, and puts the current version back when the new one does not start. An update Task runs the command the server reports in `GET /api/caffold/update`; on macOS the menu-bar app runs it too. The procedure follows how Caffold is installed, so each operating system's build carries its own, described below. Both share the attempt records and the worker:

- It records an attempt in `<data-dir>/caffold-updates/attempts/<id>/attempt.json` and starts a worker. The worker starts through a shell that exits at once, so it leaves both the caller's process tree and its process group. An agent's command timeout or the menu-bar app quitting does not stop it. The command follows the worker's `log.txt` and ends with a `Result:` line.
- Only the worker writes its attempt, except that the next attempt marks one whose worker is gone `interrupted`. The ten newest attempts are kept. Each outcome carries a short `reason` the menu-bar app and browser show as written.
- The server offers an update Task only when what installed it started it: the menu-bar app passes `--app-bundle`, and the Linux systemd unit passes `--install-root`. A server started any other way offers the release page instead.

### Checking for releases

The server and the macOS menu bar each check the latest stable GitHub release at startup. After a successful check, the next browser status request (`GET /api/caffold/update`) or menu opening checks again once six hours have passed. After an ordinary failure the interval is five minutes. A manual check in About (`POST /api/caffold/update/check`) or the menu bypasses those intervals.

A GitHub rate limit delays both automatic and manual checks, including after a restart. Each client waits for `Retry-After` and, when the quota is exhausted, the `X-RateLimit-Reset` time. Without a usable deadline, the wait starts at one minute and doubles on consecutive limits up to one hour. The server stores the limit in `<data-dir>/release-limit.json` and the menu bar uses its own preferences. The next check after the wait uses GitHub again.

### On macOS

`caffold update --app <bundle> --data-dir <dir> --port <port>` replaces the installed app with the newest version Homebrew offers. The menu-bar app runs it from **Update to Caffold X…** with `--from-menu-bar`.

1. The command refuses, recording nothing, when Homebrew is missing, Homebrew has no record of the `caffold` cask, the server on the port is not the one bundled in the app, or another update is running.
2. It records an attempt, copies the app to the attempt's `backup/`, and starts the worker.
3. The worker runs `brew update`, then `brew upgrade --cask panarch/tap/caffold`, while the app keeps running. By default Homebrew fetches its taps by itself at most once a day, while the server learns of a release from GitHub at once, so the worker fetches first. When `brew update` fails, the worker logs it and upgrades from the copy Homebrew has. An update between the GitHub Release and the tap push that follows it ends `upToDate`. When Homebrew's record is ahead of the app, which happens after a rollback, the worker runs `brew reinstall --cask` instead of the upgrade, because `brew upgrade` compares only that record with the tap.
4. When the installed version is newer, the worker asks the app to quit and waits up to 20 seconds for the app, its server, and the port listener to go away. It never kills a process. It then opens the new app with an empty environment, so LaunchServices supplies the user's, and waits up to 30 seconds for `/api/health` to answer with the new version from that bundle's server.
5. When the new app does not start, the worker quits it, moves it to the attempt's `failed/`, puts the backup back, and opens the previous app. When the previous app did not quit in step 4, the worker puts the backup back without restarting anything.

The outcome is one of `upToDate`, `homebrewFailed`, `succeeded`, `rolledBack`, `restoreFailed`, or `interrupted`. The worker requests LaunchServices removal for each backup and failed app. Once the replacement or rollback is complete, it retains the previous app in `backup/` or the failed app in `failed/` as a verified `.app.zip`. An up-to-date or failed Homebrew operation also archives its unused backup.

Only the newest attempt normally keeps an archive. If the current archive fails verification, all earlier recovery copies stay in place. Once it passes, the worker discards eligible apps and ZIPs from older completed attempts directly, without another archive or signature check. It logs the path and cause for any copy it cannot safely remove and continues with the others. Check `log.txt` before retrying. Outstanding recovery files can extend the history beyond ten attempts. Review interrupted attempts and failed restores individually. See the [local recovery guide](../development/macos-local-app.md#install-artifacts-and-rollback) for inspection, conversion and restoration.

The menu-bar app checks for releases independently of the server. It refuses to update while connected to an externally managed server and offers the release page for a copy Homebrew did not install. It shows the result of an attempt it started once, in an alert from whichever app is running when the attempt ends.

### On Linux

The install script keeps each version in its own directory, points the `caffold` link at the version in use, and runs the server as the systemd user service `caffold.service`; [the Linux distribution README](../../distribution/linux/README.md#installed-layout) describes that layout. The service stops only the server on a restart, so an update worker keeps running across it.

`caffold update --install-root <dir> --data-dir <dir> --port <port>` updates that installation:

1. The command refuses, recording nothing, when the `caffold` link in `~/.local/bin` does not name an executable under `<install-root>/versions/<version>/`, when the service's main process, which `systemctl --user show` reports, does not run that executable, or when another update is running.
2. It records an attempt and starts the worker.
3. The worker asks GitHub for the newest stable release and ends `upToDate` when it is not newer. Otherwise it downloads `Caffold-<version>-linux-<arch>.tar.gz` and its `.sha256` from that release, checks one against the other, unpacks the archive into `versions/.partial-<version>`, requires `caffold` and `caffold-runner` in it, and moves it to `versions/<version>`. A failure in any of these steps ends `downloadFailed` with nothing else changed.
4. The worker points the link at the new version in one rename, runs `systemctl --user restart caffold.service`, and waits up to 30 seconds for `/api/health` to answer with the new version while the service's main process runs that version's executable. It then removes every version directory but the new and the previous one.
5. When the new version does not start, the worker points the link back, restarts the service, and waits for the previous version the same way.

The outcome is one of `upToDate`, `downloadFailed`, `succeeded`, `rolledBack`, `restoreFailed`, or `interrupted`.

Caffold never installs an update without someone starting it.
