import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const buildInfoHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith("build-info.js")) {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const BUILD_INFO={id:'test',version:'test',number:0}",
      };
    }
    return nextResolve(specifier, context);
  },
});
const registry = installCustomElementUnitRegistry();
await import("./page.js");
after(() => {
  registry.restore();
  buildInfoHook.deregister();
});

const { caffoldUpdatesView, lastUpdateValue } = await import("./page.js");
const { applyDisplayLocale } = await import("#app/localization.js");

test("diagnostics localize missing values and keep the runtime's actual identifiers", (t) => {
  t.after(() => applyDisplayLocale("en"));
  const about = registry.element("caffold-settings-about-page").prototype;
  const host = { health: null, updateStatus: null, caffoldUpdate: null };
  const mcp = {
    available: true,
    appServerVersion: "unknown",
    threads: [{ threadId: "original-thread", available: true, servers: [
      { name: "original-server", runtimeStatus: "connected", authStatus: "unsupported" },
      { name: "unknown", runtimeStatus: null, authStatus: null },
    ] }],
  };

  const english = about.diagnosticsText.call(host, mcp).split("\n");
  assert.ok(english.includes("Server build: unavailable"));
  assert.ok(english.includes("Prepared update: none"));

  applyDisplayLocale("ko");
  const korean = about.diagnosticsText.call(host, mcp).split("\n");
  assert.ok(korean.includes("서버 빌드: 사용 불가"));
  assert.ok(korean.includes("준비된 업데이트: 없음"));
  assert.ok(korean.includes("최신 릴리스: 확인 중"));
  assert.ok(korean.includes("Codex 앱 서버: unknown"));
  assert.ok(korean.includes('Codex MCP 스레드 "original-thread", 서버 "original-server": 런타임=connected, 인증=unsupported'));
  assert.ok(korean.includes('Codex MCP 스레드 "original-thread", 서버 "unknown": 런타임=사용 불가, 인증=알 수 없음'));
});

function answered(status) {
  return { checking: false, status, error: null };
}

const NEWER = {
  version: "0.18.2",
  latestRelease: {
    version: "0.18.3",
    url: "https://github.com/caffold/caffold/releases/tag/v0.18.3",
  },
  updateAvailable: true,
  updateTask: { cwd: "data/caffold-updates", command: "caffold update" },
};

test("tells each update state in one sentence", () => {
  const view = (snapshot, health) => caffoldUpdatesView(snapshot, health);

  assert.deepEqual(
    view({ checking: true, status: null, error: null }, { version: "0.18.2" }),
    {
      summary: "Checking for updates…",
      checking: true,
      version: "0.18.2",
      latest: null,
      lastUpdate: null,
      action: "check-for-updates",
      actionEnabled: false,
    },
  );

  const offer = ({ action, actionEnabled }) => ({ action, actionEnabled });
  const check = { action: "check-for-updates", actionEnabled: true };

  const unreachable = view({ checking: false, status: null, error: "Request timed out." });
  assert.equal(unreachable.summary, "Caffold could not check for updates.\nRequest timed out.");
  assert.deepEqual(offer(unreachable), check);

  const githubFailed = view(answered({ version: "0.18.2", releaseError: "GitHub answered HTTP 403 Forbidden.", updateAvailable: false }));
  assert.equal(
    githubFailed.summary,
    "Caffold could not check for updates.\nGitHub answered HTTP 403 Forbidden.",
  );
  assert.deepEqual(offer(githubFailed), check);

  const upToDate = view(answered({ ...NEWER, latestRelease: { ...NEWER.latestRelease, version: "0.18.2" }, updateAvailable: false, updateTask: undefined }));
  assert.equal(upToDate.summary, "Caffold is up to date.");
  assert.deepEqual(offer(upToDate), check);

  const available = view(answered(NEWER));
  assert.equal(
    available.summary,
    "Caffold 0.18.3 is available. The menu-bar app can also update it.",
  );
  assert.deepEqual(offer(available), { action: "update-caffold", actionEnabled: true });
  assert.deepEqual(available.latest, {
    text: "0.18.3",
    url: "https://github.com/caffold/caffold/releases/tag/v0.18.3",
  });
  assert.equal(available.version, "0.18.2");

  const elsewhere = view(answered({ ...NEWER, updateTask: undefined }));
  assert.equal(
    elsewhere.summary,
    "Caffold 0.18.3 is available. Install it from the release page.",
  );
  assert.deepEqual(offer(elsewhere), check);

  const running = view(answered({
    ...NEWER,
    runningAttempt: { id: "a", fromVersion: "0.18.2", outcome: "running" },
  }));
  assert.equal(running.summary, "Updating to Caffold 0.18.3…");
  assert.equal(running.checking, true);
  assert.deepEqual(offer(running), { action: "update-caffold", actionEnabled: false });
});

test("a GitHub limit keeps the HTTP diagnosis and leaves window reload available", (t) => {
  t.after(() => applyDisplayLocale("en"));
  applyDisplayLocale("ko");
  const limited = answered({
    releaseError: "GitHub answered HTTP 429 Too Many Requests.",
    releaseRetryAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const view = caffoldUpdatesView(limited);
  assert.match(view.summary, /GitHub 요청 한도/);
  assert.doesNotMatch(view.summary, /429/);
  assert.equal(view.actionEnabled, false);
  assert.equal(view.latest.text, "GitHub에서 확인");
  const reload = caffoldUpdatesView(limited, null, true);
  assert.equal(reload.action, "reload-update");
  assert.equal(reload.actionEnabled, true);

  const about = registry.element("caffold-settings-about-page").prototype;
  const diagnostics = about.diagnosticsText.call({ caffoldUpdate: limited });
  assert.match(diagnostics, /HTTP 429 Too Many Requests/);
});

test("invalid retry times leave an ordinary failure actionable", () => {
  const view = caffoldUpdatesView(answered({
    releaseError: "GitHub answered HTTP 403 Forbidden.",
    releaseRetryAt: "invalid",
  }));
  assert.match(view.summary, /HTTP 403/);
  assert.equal(view.actionEnabled, true);
  assert.equal(view.latest.url, null);
});

test("keeps the last answer on show while a check runs", () => {
  const last = answered({
    ...NEWER,
    latestRelease: { ...NEWER.latestRelease, version: "0.18.2" },
    updateAvailable: false,
    updateTask: undefined,
    lastAttempt: {
      id: "a",
      fromVersion: "0.18.1",
      toVersion: "0.18.2",
      outcome: "succeeded",
      finishedAt: "2026-10-04T12:10:00Z",
    },
  });
  const settled = caffoldUpdatesView(last);
  const checking = caffoldUpdatesView({ ...last, checking: true });

  assert.equal(checking.summary, "Checking for updates…");
  assert.equal(checking.checking, true);
  assert.equal(checking.version, settled.version);
  assert.deepEqual(checking.latest, settled.latest);
  assert.deepEqual(checking.lastUpdate, settled.lastUpdate);
  assert.equal(checking.action, "check-for-updates");
  assert.equal(checking.actionEnabled, false);
});

test("offers a reload first while this window has a new build", () => {
  const upToDate = answered({
    ...NEWER,
    latestRelease: { ...NEWER.latestRelease, version: "0.18.2" },
    updateAvailable: false,
    updateTask: undefined,
  });
  const reload = {
    summary: "A new build of Caffold is ready. Reload to use it.",
    checking: false,
    action: "reload-update",
    actionEnabled: true,
  };
  const offer = ({ summary, checking, action, actionEnabled }) => ({
    summary,
    checking,
    action,
    actionEnabled,
  });

  // Alone, before a release to install, and while an answer is on its way.
  for (const snapshot of [
    upToDate,
    answered(NEWER),
    { ...upToDate, checking: true },
    { checking: true, status: null, error: null },
  ]) {
    assert.deepEqual(offer(caffoldUpdatesView(snapshot, null, true)), reload);
  }

  // The release stays on show beside it.
  const beforeRelease = caffoldUpdatesView(answered(NEWER), null, true);
  assert.equal(beforeRelease.version, "0.18.2");
  assert.deepEqual(beforeRelease.latest, caffoldUpdatesView(answered(NEWER)).latest);
});

test("tells how the last update ended", () => {
  const attempt = (outcome, extra = {}) => ({
    id: "a",
    fromVersion: "0.18.2",
    toVersion: "0.18.3",
    outcome,
    ...extra,
  });

  assert.deepEqual(lastUpdateValue(attempt("succeeded")), {
    text: "Updated to 0.18.3",
    state: "positive",
  });
  assert.deepEqual(
    lastUpdateValue(attempt("rolledBack", { reason: "0.18.3 could not start" })),
    { text: "Rolled back to 0.18.2 — 0.18.3 could not start", state: "negative" },
  );
  assert.equal(
    lastUpdateValue(attempt("rolledBack", { reason: "Caffold did not quit" })).text,
    "Rolled back to 0.18.2 — Caffold did not quit",
  );
  assert.deepEqual(lastUpdateValue(attempt("homebrewFailed")), {
    text: "Homebrew could not update",
    state: "negative",
  });
  assert.deepEqual(lastUpdateValue(attempt("downloadFailed")), {
    text: "Could not download the update",
    state: "negative",
  });
  assert.deepEqual(lastUpdateValue(attempt("upToDate")), {
    text: "Already up to date",
    state: "",
  });
  assert.deepEqual(lastUpdateValue(attempt("restoreFailed")), {
    text: "Could not restore 0.18.2",
    state: "negative",
  });
  assert.deepEqual(lastUpdateValue(attempt("interrupted")), {
    text: "Interrupted",
    state: "negative",
  });
  assert.equal(lastUpdateValue(attempt("running")), null);
  assert.equal(lastUpdateValue(null), null);

  const timed = lastUpdateValue(
    attempt("succeeded", { finishedAt: "2026-10-04T12:10:00Z" }),
  );
  assert.match(timed.text, /^Updated to 0\.18\.3 · .+/);
});
