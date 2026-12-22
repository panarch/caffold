import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";

const repoRoot = resolve(import.meta.dirname, "../../..");
const installer = resolve(repoRoot, "desktop/macos/install-local");

const archiveScript = resolve(repoRoot, "desktop/macos/app-archive.sh");

function restoredMarker(directory, zip) {
  const destination = mkdtempSync(join(directory, "../restored-"));
  execFileSync("unzip", ["-q", join(directory, zip), "-d", destination]);
  const app = join(destination, zip.slice(0, -4));
  for (const path of ["MacOS/CaffoldServer", "Resources/caffold", "Resources/caffold-runner"]) {
    assert.equal(statSync(join(app, "Contents", path)).mode & 0o777, 0o755);
  }
  return readFileSync(join(app, "marker"), "utf8").trim();
}

function withFakeProcessTools(psOutput, listenerOutput, operation) {
  const directory = mkdtempSync(join(tmpdir(), "caffold-install-test-"));
  const fakePs = join(directory, "ps");
  const fakeLsof = join(directory, "lsof");
  writeFileSync(fakePs, `#!/bin/sh\nprintf '%s' "$FAKE_PS_OUTPUT"\n`, { mode: 0o755 });
  writeFileSync(fakeLsof, `#!/bin/sh\nprintf '%s' "$FAKE_LSOF_OUTPUT"\n`, { mode: 0o755 });
  try {
    return operation({
      ...process.env,
      PATH: `${directory}:/usr/bin:/bin:/usr/sbin:/sbin`,
      FAKE_PS_OUTPUT: psOutput,
      FAKE_LSOF_OUTPUT: listenerOutput,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function checkStopped(psOutput = "", listenerOutput = "") {
  const target = "/Applications/Caffold Server.app";
  return withFakeProcessTools(psOutput, listenerOutput, (env) =>
    spawnSync(installer, ["--check-stopped"], {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...env,
        CAFFOLD_SERVER_APP_TARGET: target,
        CAFFOLD_SERVER_STOP_ATTEMPTS: "1",
        CAFFOLD_SERVER_STOP_INTERVAL: "0",
      },
    }),
  );
}

test("local installer validates its shell and documents a read-only preflight", () => {
  const syntax = spawnSync("bash", ["-n", installer], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.equal(syntax.status, 0, syntax.stderr);

  const help = spawnSync(installer, ["--help"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--check-stopped/);
});

test("local installer accepts a fully stopped target runtime", () => {
  const result = checkStopped();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /fully stopped/);
});

test("a surviving Copilot Task adapter does not own the stopped backend", () => {
  const server = "/Applications/Caffold Server.app/Contents/Resources/caffold";
  const adapter = ` 430 ${server} copilot-adapter --program /usr/local/bin/copilot\n`;
  assert.equal(checkStopped(adapter).status, 0);

  const stillServing = checkStopped(`${adapter} 431 ${server} serve --port 5178\n`);
  assert.notEqual(stillServing.status, 0);
  assert.match(stillServing.stderr, /431/);
  assert.doesNotMatch(stillServing.stderr, /430/);
});

test("local installer detects a bundled server after its listener is gone", () => {
  const server = "/Applications/Caffold Server.app/Contents/Resources/caffold";
  const result = checkStopped(` 431 ${server} serve --port 5178\n`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /bundled server processes/);
  assert.match(result.stderr, /431/);
  assert.doesNotMatch(result.stderr, /listener PIDs/);
});

test("local installer treats an unrelated port listener as a blocking owner", () => {
  const result = checkStopped("", "902\n");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /port 5178 listener PIDs/);
  assert.match(result.stderr, /902/);
});

test("rollback stops the replacement before restoring and verifies old health", () => {
  const source = readFileSync(installer, "utf8");
  assert.doesNotMatch(
    source,
    /^\s*(?:kill|killall|pkill)\b/m,
    "the installer must never force-kill a process it did not start",
  );

  const rollbackStart = source.indexOf("rollback_on_error() {");
  const rollback = source.slice(rollbackStart, source.indexOf("case \"${TARGET_APP}\"", rollbackStart));
  const stopIndex = rollback.indexOf('stop_installed_app "The newly installed Caffold Server"');
  const restoreIndex = rollback.indexOf('mv -- "${backup_app}" "${TARGET_APP}"');
  const verifyIndex = rollback.indexOf('start_and_verify "" "The restored Caffold Server"');

  assert.ok(stopIndex >= 0, "rollback must stop the failed replacement");
  assert.ok(restoreIndex > stopIndex, "rollback must restore only after the runtime stops");
  assert.ok(verifyIndex > restoreIndex, "rollback must health-check the restored app");
});

test("failed replacement restores the previous app only after the new runtime stops", () => {
  replaceInstalledApp(
    { healthyMarker: "old" },
    ({ result, directory, targetApp, failureDir, stateFile, lsregisterCalls }) => {
      assert.notEqual(result.status, 0, "the intentionally unhealthy new app must fail");
      assert.equal(readFileSync(join(targetApp, "marker"), "utf8").trim(), "old");
      assert.equal(readFileSync(stateFile, "utf8").trim(), "old");
      assert.match(result.stderr, /previous app was restored and is healthy/);
      assert.deepEqual(readdirSync(join(directory, "installed")), ["Caffold Server.app"]);

      const [failedBundle] = readdirSync(failureDir);
      assert.match(failedBundle, /^Caffold Server-\d{8}-\d{6}-001-22222222\.app\.zip$/);
      assert.equal(restoredMarker(failureDir, failedBundle), "new");
      assert.deepEqual(lsregisterCalls, [`-u ${join(failureDir, failedBundle.slice(0, -4))}`]);
    },
  );
});

test("rollback keeps the three newest failed bundles", () => {
  const failures = olderBundles(3);
  replaceInstalledApp(
    { healthyMarker: "old", failures },
    ({ result, failureDir, lsregisterCalls, archiveCalls }) => {
      assert.deepEqual(archiveCalls, ["-c", "-x", "verify"]);
      assert.notEqual(result.status, 0);
      const kept = readdirSync(failureDir).sort();
      assert.equal(kept.length, 3);
      assert.deepEqual(kept.slice(0, 2), failures.slice(1));
      assert.equal(restoredMarker(failureDir, kept[2]), "new");
      assert.equal(lsregisterCalls.at(-1), `-u ${join(failureDir, failures[0])}`);
    },
  );
});

test("successful replacement unregisters the build and the replaced app", () => {
  replaceInstalledApp(
    { healthyMarker: "new" },
    ({ result, sourceApp, targetApp, backupDir, lsregisterCalls }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(join(targetApp, "marker"), "utf8").trim(), "new");
      const [backup] = readdirSync(backupDir);
      assert.match(backup, /^Caffold Server-\d{8}-\d{6}-001-11111111-dirty\.app\.zip$/);
      assert.equal(restoredMarker(backupDir, backup), "old");
      assert.deepEqual(lsregisterCalls, [`-u ${sourceApp}`, `-u ${join(backupDir, backup.slice(0, -4))}`]);
    },
  );
});

test("successful replacement prunes app backups to the ten newest", () => {
  const backups = olderBundles(10);
  const dataBackup = "caffold-v11-before-notes-20260101-000000.redb";
  replaceInstalledApp(
    { healthyMarker: "new", backups: [...backups, dataBackup] },
    ({ result, backupDir, lsregisterCalls, archiveCalls }) => {
      assert.deepEqual(archiveCalls, ["-c", "-x", "verify"]);
      assert.equal(result.status, 0, result.stderr);
      const kept = readdirSync(backupDir).filter((name) => name.includes(".app")).sort();
      assert.equal(kept.length, 10);
      assert.deepEqual(kept.slice(0, 9), backups.slice(1));
      assert.equal(restoredMarker(backupDir, kept[9]), "old");
      assert.ok(readdirSync(backupDir).includes(dataBackup), "other backups must stay");
      assert.equal(lsregisterCalls.at(-1), `-u ${join(backupDir, backups[0])}`);
      assert.ok(result.stdout.includes(`removed:   ${join(backupDir, backups[0])}\n`), result.stdout);
    },
  );
});

test("an open expired app does not stop rotation or evict a keeper", () => {
  const backups = olderBundles(12);
  backups[1] += ".zip";
  replaceInstalledApp(
    { healthyMarker: "new", backups, simulate: "oneBusy" },
    ({ result, backupDir, archiveCalls, lsregisterCalls }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /Cannot confirm .* is idle/);
      assert.ok(result.stderr.includes(join(backupDir, backups[2])));
      const kept = readdirSync(backupDir).sort();
      assert.deepEqual(kept.slice(0, -1), backups.slice(2));
      assert.equal(restoredMarker(backupDir, kept.at(-1)), "old");
      assert.deepEqual(archiveCalls, ["-c", "-x", "verify"]);
      assert.ok(!lsregisterCalls.some((line) => line.endsWith(".zip")));
    },
  );
});

test("a failed removal leaves the expired ZIP and continues with the next app", () => {
  const backups = olderBundles(11);
  backups[1] += ".zip";
  replaceInstalledApp(
    { healthyMarker: "new", backups, simulate: "remove" },
    ({ result, backupDir, archiveCalls }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /Permission denied/);
      assert.ok(result.stderr.includes(`Could not discard ${join(backupDir, backups[1])}`));
      assert.equal(readFileSync(join(backupDir, backups[1]), "utf8"), "data\n");
      assert.deepEqual(readdirSync(backupDir).sort().slice(0, -1), backups.slice(1));
      assert.deepEqual(archiveCalls, ["-c", "-x", "verify"]);
    },
  );
});

test("a pending archive error leaves the app and continues with independent copies", () => {
  const backups = olderBundles(10);
  for (const index of [8, 9]) {
    backups[index] = backups[index].replace("-00000000.app", "-001-00000000.app");
  }
  replaceInstalledApp(
    { healthyMarker: "new", backups, simulate: "pending" },
    ({ result, backupDir }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /No space left/);
      assert.ok(result.stderr.includes(join(backupDir, backups[9])));
      assert.ok(existsSync(join(backupDir, backups[9], "marker")));
      assert.equal(restoredMarker(backupDir, backups[8] + ".zip"), backups[8]);
      assert.ok(!existsSync(join(backupDir, backups[0])));
      assert.equal(readdirSync(backupDir).length, 10);
    },
  );
});

test("when the new backup cannot be archived, old backups stay and pending work continues", () => {
  const backups = olderBundles(10);
  backups[9] = backups[9].replace("-00000000.app", "-001-00000000.app");
  replaceInstalledApp(
    { healthyMarker: "new", backups, simulate: "current" },
    ({ result, backupDir }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /Keeping earlier copies/);
      assert.ok(existsSync(join(backupDir, backups[0], "marker")));
      assert.equal(restoredMarker(backupDir, backups[9] + ".zip"), backups[9]);
      const kept = readdirSync(backupDir).sort();
      assert.equal(kept.length, 11);
      assert.equal(readFileSync(join(backupDir, kept.at(-1), "marker"), "utf8").trim(), "old");
    },
  );
});

test("an unhealthy rollback leaves recovery copies untouched", () => {
  const failures = olderBundles(3);
  replaceInstalledApp(
    { healthyMarker: "neither", failures },
    ({ result, failureDir, archiveCalls, run }) => {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /restored but did not become healthy/);
      assert.deepEqual(archiveCalls, []);
      const kept = readdirSync(failureDir).sort();
      assert.deepEqual(kept.slice(0, 3), failures);
      assert.match(kept[3], /\.app\.recovering$/);

      const recovery = join(failureDir, kept[3], "marker");
      const retry = run(installer, [], "", { FAKE_HEALTHY_MARKER: "old" });
      assert.match(retry.stderr, /previous app was restored and is healthy/);
      assert.equal(readFileSync(recovery, "utf8").trim(), "new");
      assert.equal(readdirSync(failureDir).length, 4);
    },
  );
});

test("unregistering tolerates an unregistered path and reports any other failure", () => {
  const lsregister = [
    'printf "%s\\n" "$*" >>"$FAKE_LSREGISTER_LOG"',
    'case "$2" in',
    '  */source/*) printf "failed to scan %s: -10814\\n" "$2" ;;',
    '  *) printf "failed to scan %s: -10822\\n" "$2" ;;',
    "esac",
    "exit 1",
  ].join("\n");
  replaceInstalledApp({ healthyMarker: "new", lsregister }, ({ result, sourceApp, backupDir }) => {
    assert.equal(result.status, 0, result.stderr);
    const [backup] = readdirSync(backupDir);
    assert.doesNotMatch(result.stderr, /-10814/);
    assert.ok(
      result.stderr.includes(`LaunchServices did not unregister ${join(backupDir, backup.slice(0, -4))}`),
      result.stderr,
    );
    assert.ok(!result.stderr.includes(sourceApp), result.stderr);
  });
});

for (const simulate of ["space", "content", "mode", "signature", "busy", "referenced", "inspection"]) {
  test(`retirement preserves the input on ${simulate} and can be retried`, () => {
    replaceInstalledApp({ healthyMarker: "new", simulate }, ({ result, run, backupDir, targetApp }) => {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /Could not retire/);
      assert.equal(readFileSync(join(targetApp, "marker"), "utf8").trim(), "new");
      const pending = readdirSync(backupDir).find((name) => name.endsWith(".app"));
      const path = join(backupDir, pending);
      assert.equal(readFileSync(join(path, "marker"), "utf8").trim(), "old");

      const retry = run("/bin/bash", [archiveScript, "--retire", path]);
      assert.equal(retry.status, 0, retry.stderr);
      assert.deepEqual(readdirSync(backupDir), [pending + ".zip"]);
      assert.equal(restoredMarker(backupDir, pending + ".zip"), "old");
    });
  });
}

test("repeated installation preserves external input, links and unrelated backups", () => {
  replaceInstalledApp({ healthyMarker: "new" }, ({ result, run, sourceApp, backupDir, targetApp }) => {
    assert.equal(result.status, 0, result.stderr);

    const link = join(backupDir, olderBundles(1)[0]);
    symlinkSync(sourceApp, link);
    const separate = join(backupDir, "Caffold Server-20260101-other.app");
    mkdirSync(separate);
    const again = run(installer, ["--skip-build"]);
    assert.equal(again.status, 0, again.stderr);
    assert.ok(existsSync(separate) && existsSync(link));
    assert.ok(existsSync(sourceApp) && existsSync(targetApp));
    assert.equal(readdirSync(backupDir).filter((name) => name.endsWith(".zip")).length, 2);
  });
});

test("an interrupted publication never replaces a conflicting ZIP", () => {
  replaceInstalledApp({ healthyMarker: "new", simulate: "space" }, ({ run, backupDir }) => {
    const [name] = readdirSync(backupDir);
    const pending = join(backupDir, name);
    writeFileSync(pending + ".zip", "unrelated");
    const retry = run("/bin/bash", [archiveScript, "--retire", pending]);
    assert.notEqual(retry.status, 0);
    assert.equal(readFileSync(pending + ".zip", "utf8"), "unrelated");
    assert.equal(readFileSync(join(pending, "marker"), "utf8").trim(), "old");
  });
});

test("installation builds privately and cleans only its own staging directory", () => {
  replaceInstalledApp({ healthyMarker: "new" }, ({ directory, sourceApp, run }) => {
    const checkout = join(directory, "checkout");
    const scripts = join(checkout, "desktop", "macos");
    const build = join(checkout, "target", "caffold-server", "Caffold Server.app");
    mkdirSync(scripts, { recursive: true });
    mkdirSync(build, { recursive: true });
    writeFileSync(join(build, "explicit"), "keep");
    const local = join(scripts, "install-local");
    copyFileSync(installer, local);
    copyFileSync(archiveScript, join(scripts, "app-archive.sh"));
    writeFileSync(join(directory, "bin", "git"), '#!/bin/sh\necho "$FAKE_BUILD_ID"\n', { mode: 0o755 });
    writeFileSync(join(directory, "bin", "cargo"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(scripts, "package-app"), `#!/bin/sh
set -eu
test "$1" = build
test "$2" = --output-dir
mkdir "$3"
cp -R "$FAKE_SOURCE" "$3/Caffold Server.app"
test "$FAKE_ERROR" != build
`, { mode: 0o755 });

    for (const error of ["build", ""]) {
      const result = run(local, [], error, {
        CAFFOLD_SERVER_APP_SOURCE: "",
        CAFFOLD_LOCAL_INSTALL_SKIP_BUILD: "false",
        FAKE_SOURCE: sourceApp,
      });
      assert.equal(result.status, error ? 1 : 0, result.stderr);
      assert.equal(readFileSync(join(build, "explicit"), "utf8"), "keep");
      assert.deepEqual(readdirSync(join(directory, "installed")), ["Caffold Server.app"]);
    }
  });
});

function olderBundles(count) {
  return Array.from(
    { length: count },
    (_, index) => `Caffold Server-20260101-${String(index).padStart(6, "0")}-00000000.app`,
  );
}

function replaceInstalledApp(
  { healthyMarker, lsregister, backups = [], failures = [], simulate = "" },
  operation,
) {
  const directory = mkdtempSync(join(tmpdir(), "caffold-install-replace-"));
  const fakeBin = join(directory, "bin");
  const sourceApp = join(directory, "source", "Caffold Server.app");
  const targetApp = join(directory, "installed", "Caffold Server.app");
  const backupDir = join(directory, "backups");
  const failureDir = join(directory, "install-failures");
  const stateFile = join(directory, "runtime-state");
  const lsregisterLog = join(directory, "lsregister.log");
  const archiveLog = join(directory, "archive.log");
  const commit = spawnSync("git", ["rev-parse", "--short=8", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
  }).stdout.trim();
  mkdirSync(fakeBin, { recursive: true });

  function makeApp(path, marker, buildCommit = "00000000") {
    mkdirSync(join(path, "Contents", "MacOS"), { recursive: true });
    mkdirSync(join(path, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(path, "Contents", "MacOS", "CaffoldServer"), "wrapper\n", {
      mode: 0o755,
    });
    writeFileSync(join(path, "Contents", "Resources", "caffold"), "server\n", {
      mode: 0o755,
    });
    writeFileSync(
      join(path, "Contents", "Resources", "caffold-runner"),
      "runner\n",
      { mode: 0o755 },
    );
    // The fake plutil answers -extract with this file's contents.
    writeFileSync(join(path, "Contents", "Info.plist"), `${buildCommit}\n`);
    writeFileSync(join(path, "marker"), `${marker}\n`);
  }

  function tool(name, source) {
    writeFileSync(join(fakeBin, name), `#!/bin/sh\nset -eu\n${source}\n`, { mode: 0o755 });
  }

  makeApp(sourceApp, "new", "22222222");
  makeApp(targetApp, "old", "11111111-dirty");
  for (const [bundleDir, names] of [
    [backupDir, backups],
    [failureDir, failures],
  ]) {
    mkdirSync(bundleDir, { recursive: true });
    for (const name of names) {
      if (name.endsWith(".app")) {
        makeApp(join(bundleDir, name), name);
      } else {
        writeFileSync(join(bundleDir, name), "data\n");
      }
    }
  }
  writeFileSync(stateFile, "stopped\n");

  tool("rm", `
    case "$FAKE_ERROR:$*" in
      remove:*-000001-00000000.app.zip) echo "Permission denied" >&2; exit 1 ;;
    esac
    exec /bin/rm "$@"
  `);
  tool("codesign", `
    case "$*" in
      */restore/*) echo verify >>"$FAKE_ARCHIVE_LOG"
                   if [ "$FAKE_ERROR" = signature ]; then exit 1; fi ;;
    esac
  `);
  tool("plutil", `
    if [ "$1" = -extract ]; then
      case "$2" in
        CFBundleIdentifier) echo io.panarch.caffold.server ;;
        *) /bin/cat "$6" ;;
      esac
    fi
  `);
  tool("ditto", `
    case "$1" in
      -c) echo -c >>"$FAKE_ARCHIVE_LOG"
          case "$FAKE_ERROR:$5" in
            space:*|current:*11111111-dirty.app|pending:*-000009-001-00000000.app)
              echo "No space left" >&2; exit 1 ;;
          esac
          cd "$(dirname "$5")"
          exec zip -qr "$6" "$(basename "$5")" ;;
      -x) echo -x >>"$FAKE_ARCHIVE_LOG"
          unzip -q "$3" -d "$4"
          case "$FAKE_ERROR" in
            content) echo changed >"$4"/*.app/marker ;;
            mode) chmod 644 "$4"/*.app/Contents/Resources/caffold-runner ;;
          esac ;;
      *) exec /bin/cp -R "$1" "$2" ;;
    esac
  `);
  tool(
    "open",
    'marker="$(/bin/cat "$1/marker")"\nprintf "%s\\n" "$marker" >"$FAKE_STATE_FILE"',
  );
  tool("osascript", 'printf "stopped\\n" >"$FAKE_STATE_FILE"');
  tool(
    "curl",
    'state="$(/bin/cat "$FAKE_STATE_FILE")"\nif [ "$state" = "$FAKE_HEALTHY_MARKER" ]; then\n  printf \'{"status":"ok","buildId":"%s"}\\n\' "$FAKE_BUILD_ID"\n  exit 0\nfi\nexit 22',
  );
  tool("lsregister", lsregister ?? 'printf "%s\\n" "$*" >>"$FAKE_LSREGISTER_LOG"');
  tool("lsof", `
    if [ "$1" = -nP ]; then
      case "$FAKE_ERROR:$*" in
        busy:*|oneBusy:*-000002-00000000.app) echo p430; exit 0 ;;
      esac
      exit 1
    fi
    if [ "$(cat "$FAKE_STATE_FILE")" != stopped ]; then echo 902; fi
  `);
  tool("ps", `
    case "$1" in
      -axww)
        if [ "$FAKE_ERROR" = inspection ]; then exit 1; fi
        if [ "$FAKE_ERROR" = referenced ]; then
          echo 430 runner "$CAFFOLD_SERVER_BACKUP_DIR"/*.app/Contents/Resources/caffold copilot-adapter
        fi ;;
      -axo)
        if [ "$(cat "$FAKE_STATE_FILE")" != stopped ]; then
          echo " 901 $FAKE_TARGET_APP/Contents/MacOS/CaffoldServer"
          echo " 902 $FAKE_TARGET_APP/Contents/Resources/caffold serve --port 5178"
        fi ;;
      *) echo "$FAKE_TARGET_APP/Contents/Resources/caffold serve --port 5178" ;;
    esac
  `);

  try {
    const env = {
      ...process.env,
      PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      FAKE_STATE_FILE: stateFile,
      FAKE_TARGET_APP: targetApp,
      FAKE_HEALTHY_MARKER: healthyMarker,
      FAKE_BUILD_ID: commit,
      FAKE_LSREGISTER_LOG: lsregisterLog,
      FAKE_ARCHIVE_LOG: archiveLog,
      CAFFOLD_SERVER_APP_SOURCE: sourceApp,
      CAFFOLD_SERVER_APP_TARGET: targetApp,
      CAFFOLD_SERVER_BACKUP_DIR: backupDir,
      CAFFOLD_LOCAL_INSTALL_SKIP_BUILD: "true",
      CAFFOLD_SERVER_STOP_ATTEMPTS: "1",
      CAFFOLD_SERVER_STOP_INTERVAL: "0",
      CAFFOLD_SERVER_HEALTH_ATTEMPTS: "1",
      CAFFOLD_SERVER_HEALTH_INTERVAL: "0",
    };

    const run = (program, args, error = "", overrides = {}) => spawnSync(program, args, {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...env, FAKE_ERROR: error, ...overrides },
    });

    const result = run(installer, [], simulate);
    const lsregisterCalls = existsSync(lsregisterLog)
      ? readFileSync(lsregisterLog, "utf8").split("\n").filter(Boolean)
      : [];
    return operation({
      result,
      run,
      directory,
      sourceApp,
      targetApp,
      backupDir,
      failureDir,
      stateFile,
      lsregisterCalls,
      archiveCalls: existsSync(archiveLog) ? readFileSync(archiveLog, "utf8").trim().split("\n") : [],
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
