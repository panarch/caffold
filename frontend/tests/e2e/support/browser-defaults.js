import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { installTaskSseControllerInBrowser } from "./task-sse-fixture.js";

// The suite runs the real libraries the app loads from jsDelivr rather than
// stand-ins: a document or terminal that fails to render produces no fallback
// content to assert against.
const CDN_PACKAGES = ["@msagl/core", "pdfjs-dist", "@aiden0z/pptx-renderer", "@rhwp/core", "mermaid", "@pierre/words", "@xterm/xterm", "@xterm/addon-fit"].map(
  (name) => ({
    root: installedPackageRoot(name),
    prefix: `${cdnPackageUrl(name)}/`,
  }),
);
// SheetJS publishes its current releases on its own CDN rather than npm, and
// the package is installed from the same release's tarball.
const SHEETJS_PACKAGE = {
  root: installedPackageRoot("xlsx"),
  prefix: `https://cdn.sheetjs.com/xlsx-${installedPackageVersion("xlsx")}/package/`,
};
const CDN_CONTENT_TYPES = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
};
// jsDelivr's `+esm` URL serves a package as one module whose bare imports it
// has rewritten to other `+esm` URLs. The suite builds the same module graph
// from the installed packages.
const CDN_ESM_MODULES = new Map([
  [`${cdnPackageUrl("docx-preview")}/+esm`, docxPreviewModule],
  [`${cdnPackageUrl("jszip")}/+esm`, jszipModule],
]);

export function mockTaskStoreStatus(overrides = {}) {
  return {
    state: "ready",
    blocksTaskOperations: false,
    diagnosticMessage: "",
    ...overrides,
  };
}

export function mockCodexStatus(overrides = {}) {
  return {
    readiness: {
      state: "ready",
      blocksTaskOperations: false,
      reasonCode: "ready",
      diagnosticMessage: "Codex is ready for Task operations.",
      minimumSupportedVersion: "0.147.0",
      detectedExecutable: {
        path: "/Users/example/.local/bin/codex",
        version: "0.147.0",
      },
      managedExecutable: {
        path: "/Users/example/.codex/packages/standalone/current/codex",
        version: "0.147.0",
      },
      runningAppServerVersion: "0.147.0",
    },
    account: {
      accountType: "chatgpt",
      email: "user@example.com",
      planType: "pro",
    },
    rateLimits: {
      rateLimitResetCredits: {
        availableCount: 3,
      },
      rateLimits: {
        primary: {
          usedPercent: 83,
          resetsAt: 1914709200,
          windowDurationMins: 300,
        },
        secondary: {
          usedPercent: 31,
          resetsAt: 1915243200,
          windowDurationMins: 10080,
        },
      },
    },
    usage: {
      summary: {
        lifetimeTokens: 1234567,
      },
    },
    appServer: {
      userAgent: "Codex Desktop/0.142.3",
      codexHome: "/Users/example/.codex",
      platformFamily: "unix",
      platformOs: "macos",
    },
    daemon: {
      status: "alreadyRunning",
      backend: "pid",
      pid: 4271,
      managedCodexPath: "/Users/example/.codex/packages/standalone/current/codex",
      managedCodexVersion: "0.147.0",
      socketPath: "/Users/example/.codex/app-server-control/app-server-control.sock",
      cliVersion: "0.147.0",
      appServerVersion: "0.147.0",
    },
    diagnostics: {
      processGeneration: 1,
      processConnected: true,
      threadSessions: {
        trackedSessions: 0,
        subscribedSessions: 0,
      },
    },
    ...overrides,
  };
}

/** An update report agreeing with `mockCodexStatus`: nothing newer to install. */
export function mockCodexUpdates(overrides = {}) {
  return {
    installedVersion: "0.147.0",
    runningVersion: "0.147.0",
    latestVersion: "0.147.0",
    automaticUpdates: "disabled",
    update: "upToDate",
    ...overrides,
  };
}

/** Caffold's own update status: this server runs the newest release. */
export function mockCaffoldUpdate(overrides = {}) {
  return {
    version: "0.18.2",
    latestRelease: {
      version: "0.18.2",
      url: "https://github.com/panarch/caffold/releases/tag/v0.18.2",
    },
    updateAvailable: false,
    ...overrides,
  };
}

export function mockClaudeStatus(overrides = {}) {
  return {
    executable: {
      path: "/Users/example/.local/bin/claude",
      version: "2.1.239 (Claude Code)",
    },
    auth: {
      loggedIn: true,
      method: "claude.ai",
      email: "user@example.com",
      subscription: "max",
    },
    usage: {
      subscriptionType: "max",
      windows: [
        {
          kind: "session",
          percent: 4,
          resetsAt: "2026-08-22T12:30:00.000+00:00",
        },
        {
          kind: "weekly_all",
          percent: 15,
          resetsAt: "2026-08-28T09:59:59.000+00:00",
        },
        {
          kind: "weekly_scoped",
          percent: 24,
          resetsAt: "2026-08-28T09:59:59.000+00:00",
          model: "Fable",
        },
      ],
    },
    runner: {
      running: true,
      pid: 4242,
      version: "0.7.2",
      sessions: 2,
      idleTimeoutSecs: 600,
    },
    ...overrides,
  };
}

/** An update report agreeing with `mockClaudeStatus`: nothing newer to install. */
export function mockClaudeUpdates(overrides = {}) {
  return {
    installedVersion: "2.1.239",
    native: true,
    channel: "latest",
    latestVersion: "2.1.239",
    sessionsOnOtherVersions: 0,
    update: "upToDate",
    ...overrides,
  };
}

export function mockGrokStatus(overrides = {}) {
  return {
    executable: {
      path: "/Users/example/.local/bin/grok",
      version: "grok 1.0.100 (a43f92cc35ed) [alpha]",
    },
    leader: {
      socketPath: "/Users/example/.grok/leader-caffold.sock",
      running: true,
      socketStale: false,
      pid: 36832,
      version: "1.0.100",
      protocolVersion: 1,
    },
    connection: {
      state: "ready",
      generation: 1,
      agentVersion: "1.0.100",
      authMethods: ["cached_token", "Grok"],
      defaultAuthMethod: "cached_token",
    },
    auth: {
      cachedSignIn: true,
      verified: {
        authenticated: true,
        mode: "Oidc",
        subscriptionTier: "SuperGrok",
        email: "user@example.com",
      },
    },
    usage: {
      percent: 8,
      period: {
        type: "USAGE_PERIOD_TYPE_WEEKLY",
        start: "2026-09-07T06:12:36.569711+00:00",
        end: "2026-09-14T06:12:36.569711+00:00",
      },
    },
    ...overrides,
  };
}

export async function installBrowserDefaults(page) {
  await page.addInitScript(installTaskSseControllerInBrowser);
  await page.route(/\/api\/task-store\/status(?:\?|$)/, (route) =>
    route.fulfill({ json: mockTaskStoreStatus() })
  );
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus()),
    }),
  );
  await page.route(/\/api\/codex\/readiness(?:\?|$)/, (route) =>
    route.fulfill({ json: { readiness: mockCodexStatus().readiness } }),
  );
  await page.route(/\/api\/diagnostics\/foreground-recovery(?:\?|$)/, (route) =>
    route.fulfill({ status: 204 }),
  );

  await page.route(/\/api\/codex\/updates(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexUpdates()),
    }),
  );

  await page.route(/\/api\/caffold\/update(?:\?|$)/, (route) =>
    route.fulfill({ json: mockCaffoldUpdate() }),
  );

  await page.route(/\/api\/claude\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockClaudeStatus()),
    }),
  );

  // Every browser test shares one server, so its Claude config directory is
  // answered here instead of read or changed there.
  await page.route(/\/api\/claude\/settings(?:\?|$)/, (route) =>
    route.fulfill({
      json: { configDir: null, defaultConfigDir: "/Users/example/.claude" },
    }),
  );

  await page.route(/\/api\/claude\/updates(?:\?|$)/, (route) =>
    route.fulfill({ json: mockClaudeUpdates() }),
  );

  // That server runs the Claude Code installed on the machine running the
  // tests, which no test may update.
  await page.route(/\/api\/claude\/update(?:\?|$)/, (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: {
          code: "claude_update_unsupported",
          message: "Browser tests answer Claude Code updates themselves.",
        },
      },
    }),
  );

  await page.route(/\/api\/grok\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockGrokStatus()),
    }),
  );

  await page.route(/\/api\/agent\/permissions(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        defaultMode: "approveForMe",
        options: [
          {
            mode: "askForApproval",
            label: "Ask for approval",
            description: "Ask before crossing the workspace boundary.",
            allowed: true,
            dangerous: false,
          },
          {
            mode: "approveForMe",
            label: "Approve for me",
            description: "Review eligible requests automatically.",
            allowed: true,
            dangerous: false,
          },
          {
            mode: "fullAccess",
            label: "Full access",
            description: "Run without sandbox restrictions.",
            allowed: true,
            dangerous: true,
          },
        ],
      }),
    }),
  );

  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ tasks: [], nextCursor: null }),
    }),
  );

  await installExternalModuleDefaults(page);
}

export async function installExternalModuleDefaults(page) {
  await page.route("https://cdn.jsdelivr.net/**", (route) => {
    const url = route.request().url();
    const esmModule = CDN_ESM_MODULES.get(url);
    if (esmModule) {
      return route.fulfill({ contentType: "text/javascript", body: esmModule() });
    }
    const file = packageAssetPath(CDN_PACKAGES, url);
    if (!file) {
      return route.abort();
    }
    return route.fulfill({ path: file, contentType: cdnContentType(file) });
  });

  await page.route("https://cdn.sheetjs.com/**", (route) => {
    const file = packageAssetPath([SHEETJS_PACKAGE], route.request().url());
    if (!file) {
      return route.abort();
    }
    return route.fulfill({ path: file, contentType: cdnContentType(file) });
  });

  await page.route("https://esm.sh/**", (route) => {
    if (route.request().url() !== "https://esm.sh/lucide@1.22.0") {
      return route.abort();
    }

    return route.fulfill({
      contentType: "text/javascript",
      body: `
        export const ArrowDownLeft = [ ["path", { d: "M17 7 7 17" }], ["path", { d: "M17 17H7V7" }] ];
        export const ArrowUpRight = [ ["path", { d: "M7 7h10v10" }], ["path", { d: "M7 17 17 7" }] ];
        export const KeyRound = [ ["path", { d: "M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" }], ["circle", { cx: "16.5", cy: "7.5", r: ".5", fill: "currentColor" }] ];
        export const LocateFixed = [ ["line", { x1: "2", x2: "5", y1: "12", y2: "12" }], ["line", { x1: "19", x2: "22", y1: "12", y2: "12" }], ["line", { x1: "12", x2: "12", y1: "2", y2: "5" }], ["line", { x1: "12", x2: "12", y1: "19", y2: "22" }], ["circle", { cx: "12", cy: "12", r: "7" }], ["circle", { cx: "12", cy: "12", r: "3" }] ];
        export const Maximize = [ ["path", { d: "M8 3H5a2 2 0 0 0-2 2v3" }], ["path", { d: "M21 8V5a2 2 0 0 0-2-2h-3" }], ["path", { d: "M3 16v3a2 2 0 0 0 2 2h3" }], ["path", { d: "M16 21h3a2 2 0 0 0 2-2v-3" }] ];
        export const Network = [ ["rect", { x: "16", y: "16", width: "6", height: "6", rx: "1" }], ["rect", { x: "2", y: "16", width: "6", height: "6", rx: "1" }], ["rect", { x: "9", y: "2", width: "6", height: "6", rx: "1" }], ["path", { d: "M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" }], ["path", { d: "M12 12V8" }] ];
        export const Group = [ ["path", { d: "M3 7V5c0-1.1.9-2 2-2h2" }], ["path", { d: "M17 3h2c1.1 0 2 .9 2 2v2" }], ["path", { d: "M21 17v2c0 1.1-.9 2-2 2h-2" }], ["path", { d: "M7 21H5c-1.1 0-2-.9-2-2v-2" }], ["rect", { width: "7", height: "5", x: "7", y: "7", rx: "1" }], ["rect", { width: "7", height: "5", x: "10", y: "12", rx: "1" }] ];
        export const Layers = [ [ "path", { d: "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" } ], ["path", { d: "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" }], ["path", { d: "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" }] ];
        export const Tags = [ [ "path", { d: "M13.172 2a2 2 0 0 1 1.414.586l6.71 6.71a2.4 2.4 0 0 1 0 3.408l-4.592 4.592a2.4 2.4 0 0 1-3.408 0l-6.71-6.71A2 2 0 0 1 6 9.172V3a1 1 0 0 1 1-1z" } ], ["path", { d: "M2 7v6.172a2 2 0 0 0 .586 1.414l6.71 6.71a2.4 2.4 0 0 0 3.191.193" }], ["circle", { cx: "10.5", cy: "6.5", r: ".5", fill: "currentColor" }] ];
        export const ExternalLink = [["path", { d: "M15 3h6v6" }], ["path", { d: "M10 14 21 3" }], ["path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }]];
        export const File = [
          ["path", { d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" }],
          ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
        ];
        export const ArchiveRestore = [
          ["rect", { width: "20", height: "5", x: "2", y: "3", rx: "1" }],
          ["path", { d: "M4 8v11a2 2 0 0 0 2 2h2" }],
          ["path", { d: "M20 8v11a2 2 0 0 1-2 2h-2" }],
          ["path", { d: "m9 15 3-3 3 3" }],
          ["path", { d: "M12 12v9" }],
        ];
        export const Archive = [["rect", { width: "20", height: "5", x: "2", y: "3", rx: "1" }], ["path", { d: "M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" }], ["path", { d: "M10 12h4" }]];
        export const ArchiveX = [["rect", { width: "20", height: "5", x: "2", y: "3", rx: "1" }], ["path", { d: "M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" }], ["path", { d: "m9.5 17 5-5" }], ["path", { d: "m9.5 12 5 5" }]];
        export const AlignHorizontalSpaceAround = [["rect", { width: "6", height: "10", x: "9", y: "7", rx: "2" }], ["path", { d: "M4 22V2" }], ["path", { d: "M20 22V2" }]];
        export const Ellipsis = [4,12,20].map(cx => ["circle",{cx,cy:12,r:1}]);
        export const Monitor = [["path",{d:"M2 3h20v14H2zM12 17v4M8 21h8"}]];
        export const Smartphone = [["path",{d:"M6 2h12v20H6zM11 18h2"}]];
        export const Tablet = [["path",{d:"M4 2h16v20H4zM11 18h2"}]];
        export const MonitorSmartphone = [["path",{d:"M11 17H2V3h20v4M14 9h8v12h-8zM6 21h4"}]];
        export const Bell = [["path", { d: "M10.3 21a1.9 1.9 0 0 0 3.4 0" }], ["path", { d: "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" }]];
        export const BellOff = [["path", { d: "M10.268 21a2 2 0 0 0 3.464 0" }], ["path", { d: "M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742" }], ["path", { d: "m2 2 20 20" }], ["path", { d: "M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05" }]];
        export const Bird = [["path", { d: "M3 20l6-10a6 6 0 1 1 11 5c-3 4-7 5-17 5Z" }]];
        export const Bot = [["path", { d: "M12 8V4H8" }], ["rect", { width: "16", height: "12", x: "4", y: "8", rx: "2" }], ["path", { d: "M2 14h2" }], ["path", { d: "M20 14h2" }], ["path", { d: "M15 13v2" }], ["path", { d: "M9 13v2" }]];
        export const Clock = [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "M12 6v6l4 2" }]];
        export const CheckCheck = [["path", { d: "M18 6 7 17l-5-5" }], ["path", { d: "m22 10-7.5 7.5L13 16" }]];
        export const OctagonX = [["path", { d: "m15 9-6 6" }], ["path", { d: "M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z" }], ["path", { d: "m9 9 6 6" }]];
        export const CodeXml = [["path", { d: "m18 16 4-4-4-4" }], ["path", { d: "m6 8-4 4 4 4" }], ["path", { d: "m14.5 4-5 16" }]];
        export const FileArchive = File;
        export const FileCode = [
          ["path", { d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" }],
          ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
          ["path", { d: "M10 12.5 8 15l2 2.5" }],
          ["path", { d: "m14 12.5 2 2.5-2 2.5" }],
        ];
        export const FileCog = File;
        export const FileDiff = [
          ["path", { d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" }],
          ["path", { d: "M9 10h6" }],
          ["path", { d: "M12 13V7" }],
          ["path", { d: "M9 17h6" }],
        ];
        export const MessageSquare = [
          ["path", { d: "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" }],
        ];
        export const FolderSearch = [
          ["path", { d: "M10.7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v4.1" }],
          ["path", { d: "m21 21-1.9-1.9" }],
          ["circle", { cx: "17", cy: "17", r: "3" }],
        ];
        export const FolderTree = [
          ["path", { d: "M20 10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5a1 1 0 0 1-.8-.4l-.9-1.2A1 1 0 0 0 15 3h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z" }],
          ["path", { d: "M20 21a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1h-2.9a1 1 0 0 1-.88-.55l-.42-.85a1 1 0 0 0-.92-.6H13a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z" }],
          ["path", { d: "M3 5a2 2 0 0 0 2 2h3" }],
          ["path", { d: "M3 3v13a2 2 0 0 0 2 2h3" }],
        ];
        export const Images = [
          ["path", { d: "m22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16" }],
          ["path", { d: "M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2" }],
          ["circle", { cx: "13", cy: "7", r: "1", fill: "currentColor" }],
          ["rect", { x: "8", y: "2", width: "14", height: "14", rx: "2" }],
        ];
        export const Blend = [
          ["circle", { cx: "9", cy: "9", r: "7" }],
          ["circle", { cx: "15", cy: "15", r: "7" }],
        ];
        export const FileImage = File;
        export const FileJson = FileCode;
        export const FileQuestion = File;
        export const FileTerminal = FileCode;
        export const FileText = [
          ["path", { d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" }],
          ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
          ["path", { d: "M10 9H8" }],
          ["path", { d: "M16 13H8" }],
          ["path", { d: "M16 17H8" }],
        ];
        export const CircleAlert = [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "M12 8v4" }], ["path", { d: "M12 16h.01" }]];
        export const CircleArrowUp = [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "m16 12-4-4-4 4" }], ["path", { d: "M12 16V8" }]];
        export const CircleCheck = [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "m8 12 2.5 2.5L16 9" }]];
        export const CircleDashed = [["path", { d: "M10.1 2.182a10 10 0 0 1 3.8 0" }], ["path", { d: "M13.9 21.818a10 10 0 0 1-3.8 0" }], ["path", { d: "M17.609 3.721a10 10 0 0 1 2.69 2.7" }], ["path", { d: "M2.182 13.9a10 10 0 0 1 0-3.8" }], ["path", { d: "M20.279 17.609a10 10 0 0 1-2.7 2.69" }], ["path", { d: "M21.818 10.1a10 10 0 0 1 0 3.8" }], ["path", { d: "M3.721 6.391a10 10 0 0 1 2.7-2.69" }], ["path", { d: "M6.391 20.279a10 10 0 0 1-2.69-2.7" }]];
        export const CircleDot = [["circle", { cx: "12", cy: "12", r: "10" }], ["circle", { cx: "12", cy: "12", r: "2" }]];
        export const CircleSlash = [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "m5 5 14 14" }]];
        export const Circle = [["circle", { cx: "12", cy: "12", r: "10" }]];
        export const Check = [["path", { d: "m20 6-11 11-5-5" }]];
        export const Braces = [["path", { d: "M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5c0 1.1.9 2 2 2h1" }], ["path", { d: "M16 21h1a2 2 0 0 0 2-2v-5c0-1.1.9-2 2-2a2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1" }]];
        export const ClipboardPaste = [["path", { d: "M11 14h10" }], ["path", { d: "M16 4h2a2 2 0 0 1 2 2v1.344" }], ["path", { d: "m17 18 4-4-4-4" }], ["path", { d: "M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 1.793-1.113" }], ["rect", { x: "8", y: "2", width: "8", height: "4", rx: "1" }]];
        export const Copy = [["rect", { width: "14", height: "14", x: "8", y: "8", rx: "2", ry: "2" }], ["path", { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }]];
        export const CornerDownRight = [["path", { d: "m15 10 5 5-5 5" }], ["path", { d: "M4 4v7a4 4 0 0 0 4 4h12" }]];
        export const Eye = [["path", { d: "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" }], ["circle", { cx: "12", cy: "12", r: "3" }]];
        export const ChevronUp = [["path",{ d: "m18 15-6-6-6 6" }]];
        export const GripVertical = [["path",{d:"M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01","stroke-width":"3"}]];
        export const ChevronDown = [["path", { d: "m6 9 6 6 6-6" }]];
        export const FilePlus = [
          ["path", { d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" }],
          ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
          ["path", { d: "M9 15h6" }],
          ["path", { d: "M12 18v-6" }],
        ];
        export const Power = [["path", { d: "M12 2v10" }], ["path", { d: "M18.4 6.6a9 9 0 1 1-12.77.04" }]];
        export const PowerOff = [["path", { d: "M18.36 6.64A9 9 0 0 1 20.77 15" }], ["path", { d: "M6.16 6.16a9 9 0 1 0 12.68 12.68" }], ["path", { d: "M12 2v4" }], ["path", { d: "m2 2 20 20" }]];
        export const RotateCw = [["path", { d: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" }], ["path", { d: "M21 3v5h-5" }]];
        export const Save = [["path", { d: "M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" }], ["path", { d: "M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7" }], ["path", { d: "M7 3v4a1 1 0 0 0 1 1h7" }]];
        export const TimerReset = [["path", { d: "M10 2h4" }], ["path", { d: "M12 14v-4" }], ["path", { d: "M4 13a8 8 0 0 1 8-7 8 8 0 1 1-5.3 14L4 17.6" }], ["path", { d: "M9 17H4v5" }]];
        export const Type = [["path", { d: "M12 4v16" }], ["path", { d: "M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2" }], ["path", { d: "M9 20h6" }]];
        export const Undo2 = [["path", { d: "M9 14 4 9l5-5" }], ["path", { d: "M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" }]];
        export const Upload = [["path", { d: "M12 3v12" }], ["path", { d: "m17 8-5-5-5 5" }], ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }]];
        export const Download = [["path", { d: "M12 15V3" }], ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }], ["path", { d: "m7 10 5 5 5-5" }]];
        export const ChevronFirst = [["path", { d: "m17 18-6-6 6-6" }], ["path", { d: "M7 6v12" }]];
        export const ChevronLast = [["path", { d: "m7 18 6-6-6-6" }], ["path", { d: "M17 6v12" }]];
        export const ChevronLeft = [["path", { d: "m15 18-6-6 6-6" }]];
        export const ChevronRight = [["path", { d: "m9 18 6-6-6-6" }]];
        export const Folder = [["path", { d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" }]];
        export const FolderGit2 = [
          ["path", { d: "M18 19a5 5 0 0 1-5-5v8" }],
          ["path", { d: "M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5" }],
          ["circle", { cx: "13", cy: "12", r: "2" }],
          ["circle", { cx: "20", cy: "19", r: "2" }],
        ];
        export const FolderOpen = [["path", { d: "m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" }]];
        export const FolderSymlink = Folder;
        export const GitCompare = [["circle", { cx: "18", cy: "18", r: "3" }], ["circle", { cx: "6", cy: "6", r: "3" }], ["path", { d: "M13 6h3a2 2 0 0 1 2 2v7" }], ["path", { d: "M6 9v7a2 2 0 0 0 2 2h3" }]];
        export const GitCompareArrows = [["circle", { cx: "5", cy: "6", r: "3" }], ["path", { d: "M12 6h5a2 2 0 0 1 2 2v7" }], ["path", { d: "m15 9-3-3 3-3" }], ["circle", { cx: "19", cy: "18", r: "3" }], ["path", { d: "M12 18H7a2 2 0 0 1-2-2V9" }], ["path", { d: "m9 15 3 3-3 3" }]];
        export const GitBranch = [["path", { d: "M15 6a9 9 0 0 0-9 9V3" }], ["circle", { cx: "18", cy: "6", r: "3" }], ["circle", { cx: "6", cy: "18", r: "3" }]];
        export const GitPullRequest = [["circle", { cx: "18", cy: "18", r: "3" }], ["circle", { cx: "6", cy: "6", r: "3" }], ["path", { d: "M6 9v12" }], ["path", { d: "M18 15V5" }], ["path", { d: "M18 5h-5" }]];
        export const ArrowDownUp = [["path", { d: "m3 16 4 4 4-4" }], ["path", { d: "M7 20V4" }], ["path", { d: "m21 8-4-4-4 4" }], ["path", { d: "M17 4v16" }]];
        export const Grip = [["circle", { cx: "5", cy: "5", r: "1" }], ["circle", { cx: "12", cy: "5", r: "1" }], ["circle", { cx: "19", cy: "5", r: "1" }], ["circle", { cx: "5", cy: "12", r: "1" }], ["circle", { cx: "12", cy: "12", r: "1" }], ["circle", { cx: "19", cy: "12", r: "1" }], ["circle", { cx: "5", cy: "19", r: "1" }], ["circle", { cx: "12", cy: "19", r: "1" }], ["circle", { cx: "19", cy: "19", r: "1" }]];
        export const ArrowLeft = [
          ["path", { d: "m12 19-7-7 7-7" }],
          ["path", { d: "M19 12H5" }],
        ];
        export const ArrowRight = [["path", { d: "M5 12h14" }], ["path", { d: "m12 5 7 7-7 7" }]];
        export const History = [["path", { d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }], ["path", { d: "M3 3v5h5" }], ["path", { d: "M12 7v5l4 2" }]];
        export const Info = [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "M12 16v-4" }], ["path", { d: "M12 8h.01" }]];
        export const SquareTerminal = [["path", { d: "m7 11 2-2-2-2" }], ["path", { d: "M11 13h4" }], ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2", ry: "2" }]];
        export const Keyboard = [["path", { d: "M10 8h.01" }], ["path", { d: "M12 12h.01" }], ["path", { d: "M14 8h.01" }], ["path", { d: "M16 12h.01" }], ["path", { d: "M18 8h.01" }], ["path", { d: "M6 8h.01" }], ["path", { d: "M7 16h10" }], ["path", { d: "M8 12h.01" }], ["rect", { width: "20", height: "16", x: "2", y: "4", rx: "2" }]];
        export const IdCard = [["path", { d: "M16 10h2" }], ["path", { d: "M16 14h2" }], ["path", { d: "M6.17 15a3 3 0 0 1 5.66 0" }], ["circle", { cx: "9", cy: "11", r: "2" }], ["rect", { x: "2", y: "5", width: "20", height: "14", rx: "2" }]];
        export const ImageOff = [["line", { x1: "2", x2: "22", y1: "2", y2: "22" }], ["path", { d: "M10.4 10.4 3 17.8V5a2 2 0 0 1 2-2h12.8" }], ["path", { d: "m14 14 1-1 6 6" }], ["path", { d: "M21 15V5a2 2 0 0 0-2-2h-1" }]];
        export const LoaderCircle = [["path", { d: "M21 12a9 9 0 1 1-6.2-8.6" }]];
        export const Maximize2 = [["path", { d: "M15 3h6v6" }], ["path", { d: "m21 3-7 7" }], ["path", { d: "m3 21 7-7" }], ["path", { d: "M9 21H3v-6" }]];
        export const Minimize2 = [["path", { d: "m14 10 7-7" }], ["path", { d: "M20 10h-6V4" }], ["path", { d: "m3 21 7-7" }], ["path", { d: "M4 14h6v6" }]];
        export const Minus = [["path", { d: "M5 12h14" }]];
        export const AudioLines = [["path", {d:"M2 10v4m4-8v12m4-15v18m4-13v8m4-11v14m4-9v4"}]];
        export const Phone = [["path", { d:"M5 3h3l2 5-2 2a16 16 0 0 0 6 6l2-2 5 2v3a2 2 0 0 1-2 2A18 18 0 0 1 3 5a2 2 0 0 1 2-2Z" }]];
        export const PhoneCall = [...Phone,["path",{d:"M15 3a6 6 0 0 1 6 6m-6-2a2 2 0 0 1 2 2"}]];
        export const PhoneOff = [...Phone,["path",{d:"M3 3l18 18"}]];
        export const Pause = [["path",{d:"M7 5v14M17 5v14", "stroke-width":4}]];
        export const Play = [["path",{d:"M6 4v16l14-8Z"}]];
        export const MicOff = [["path",{d:"M3 3l18 18M12 19v3M5 10v2a7 7 0 0 0 10 6M9 9v3a3 3 0 0 0 5 2M15 9V5a3 3 0 0 0-6-1"}]];
        export const Mic = [["path", { d: "M12 19v3" }], ["path", { d: "M19 10v2a7 7 0 0 1-14 0v-2" }], ["rect", { x: "9", y: "2", width: "6", height: "13", rx: "3" }]];
        export const Menu = [["path", { d: "M4 5h16" }], ["path", { d: "M4 12h16" }], ["path", { d: "M4 19h16" }]];
        export const MessageCircleQuestion = [["path", { d: "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" }], ["path", { d: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" }], ["path", { d: "M12 17h.01" }]];
        export const Orbit = [["path", {"d": "M20.341 6.484A10 10 0 0 1 10.266 21.85"}], ["path", {"d": "M3.659 17.516A10 10 0 0 1 13.74 2.152"}], ["circle", {"cx": "12", "cy": "12", "r": "3"}], ["circle", {"cx": "19", "cy": "5", "r": "2"}], ["circle", {"cx": "5", "cy": "19", "r": "2"}]];
        export const CalendarClock = [["path", {"d": "M16 14v2.2l1.6 1"}], ["path", {"d": "M16 2v4"}], ["path", {"d": "M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"}], ["path", {"d": "M3 10h5"}], ["path", {"d": "M8 2v4"}], ["circle", {"cx": "16", "cy": "16", "r": "6"}]];
        export const CalendarDays = [["path", { d: "M8 2v4" }], ["path", { d: "M16 2v4" }], ["rect", { width: "18", height: "18", x: "3", y: "4", rx: "2" }], ["path", { d: "M3 10h18" }], ["path", { d: "M8 14h.01" }], ["path", { d: "M12 14h.01" }], ["path", { d: "M16 14h.01" }], ["path", { d: "M8 18h.01" }], ["path", { d: "M12 18h.01" }], ["path", { d: "M16 18h.01" }]];
        export const Clock3 = [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "M12 6v6h4" }]];
        export const List = [["path", { d: "M3 5h.01M3 12h.01M3 19h.01M8 5h13M8 12h13M8 19h13" }]];
        export const ListTodo = [["path", { d: "M13 5h8" }], ["path", { d: "M13 12h8" }], ["path", { d: "M13 19h8" }], ["path", { d: "m3 17 2 2 4-4" }], ["rect", { x: "3", y: "4", width: "6", height: "6", rx: "1" }]];
        export const Logs = [["path", { d: "M3 5h1" }], ["path", { d: "M3 12h1" }], ["path", { d: "M3 19h1" }], ["path", { d: "M8 5h1" }], ["path", { d: "M8 12h1" }], ["path", { d: "M8 19h1" }], ["path", { d: "M13 5h8" }], ["path", { d: "M13 12h8" }], ["path", { d: "M13 19h8" }]];
        export const NotebookText = [["path", { d: "M2 6h4" }], ["path", { d: "M2 10h4" }], ["path", { d: "M2 14h4" }], ["path", { d: "M2 18h4" }], ["rect", { width: "16", height: "20", x: "4", y: "2", rx: "2" }], ["path", { d: "M9.5 8h5" }], ["path", { d: "M9.5 12H16" }], ["path", { d: "M9.5 16H14" }]];
        export const Database = [["ellipse", { cx: "12", cy: "5", rx: "8", ry: "3" }], ["path", { d: "M4 5v10c0 1.7 3.6 3 8 3s8-1.3 8-3V5" }]];
        export const Link = [["path", { d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" }], ["path", { d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" }]];
        export const Lock = [["rect", { x: "5", y: "10", width: "14", height: "10", rx: "2" }], ["path", { d: "M8 10V7a4 4 0 0 1 8 0v3" }]];
        export const Sparkles = [["path", { d: "m12 3 2.8 6.2L21 12l-6.2 2.8L12 21l-2.8-6.2L3 12l6.2-2.8Z" }]];
        export const AppWindow = [
          ["rect", { x: "2", y: "4", width: "20", height: "16", rx: "2" }],
          ["path", { d: "M10 4v4" }],
          ["path", { d: "M2 8h20" }],
          ["path", { d: "M6 4v4" }],
        ];
        export const Globe = [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "M2 12h20" }], ["ellipse", { cx: "12", cy: "12", rx: "4", ry: "10" }]];
        export const Palette = [["path", { d: "M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z" }], ["circle", { cx: "13.5", cy: "6.5", r: ".5", fill: "currentColor" }], ["circle", { cx: "17.5", cy: "10.5", r: ".5", fill: "currentColor" }], ["circle", { cx: "6.5", cy: "12.5", r: ".5", fill: "currentColor" }], ["circle", { cx: "8.5", cy: "7.5", r: ".5", fill: "currentColor" }]];
        export const PanelLeft = [["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }], ["path", { d: "M9 3v18" }]];
        export const PanelsTopLeft = [
          ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
          ["path", { d: "M3 9h18" }],
          ["path", { d: "M9 21V9" }],
        ];
        export const PanelTopOpen = [["rect", { x: "3", y: "4", width: "18", height: "16", rx: "2" }], ["path", { d: "M3 9h18" }]];
        export const Paperclip = [["path", { d: "m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551" }]];
        export const Pencil = [["path", { d: "M17 3a2.8 2.8 0 0 1 4 4L7 21H3v-4z" }]];
        export const Pin = [["path", { d: "M12 17v5" }], ["path", { d: "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" }]];
        export const PinOff = [["path", { d: "M12 17v5" }], ["path", { d: "M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89" }], ["path", { d: "m2 2 20 20" }], ["path", { d: "M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11" }]];
        export const Plus = [["path", { d: "M12 5v14" }], ["path", { d: "M5 12h14" }]];
        export const RefreshCw = [["path", { d: "M20 6v5h-5" }], ["path", { d: "M4 18v-5h5" }], ["path", { d: "M18.4 9A7 7 0 0 0 6 6.6L4 9" }], ["path", { d: "M5.6 15A7 7 0 0 0 18 17.4l2-2.4" }]];
        export const Rocket = [["path", { d: "M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" }], ["path", { d: "M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09" }], ["path", { d: "M9 12a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.4 22.4 0 0 1-4 2z" }], ["path", { d: "M9 12H4s.55-3.03 2-4c1.62-1.08 5 .05 5 .05" }]];
        export const RotateCcw = [["path", { d: "M3 12a9 9 0 1 0 3-6.7" }], ["path", { d: "M3 3v6h6" }]];
        export const Scan = [["path", { d: "M3 7V5a2 2 0 0 1 2-2h2" }], ["path", { d: "M17 3h2a2 2 0 0 1 2 2v2" }], ["path", { d: "M21 17v2a2 2 0 0 1-2 2h-2" }], ["path", { d: "M7 21H5a2 2 0 0 1-2-2v-2" }]];
        export const Settings = [["path", { d: "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" }], ["circle", { cx: "12", cy: "12", r: "3" }]];
        export const Shield = [["path", { d: "M20 13c0 5-3.5 7.5-8 9-4.5-1.5-8-4-8-9V5l8-3 8 3z" }]];
        export const ShieldCheck = [["path", { d: "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" }], ["path", { d: "m9 12 2 2 4-4" }]];
        export const Split = [["path", { d: "M16 3h5v5" }], ["path", { d: "M8 3H3v5" }], ["path", { d: "M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3" }], ["path", { d: "m15 9 6-6" }]];
        export const ArrowUp = [["path", { d: "m5 12 7-7 7 7" }], ["path", { d: "M12 19V5" }]];
        export const Square = [["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }]];
        export const SquareCheck = [...Square, ["path", { d: "m9 12 2 2 4-4" }]];
        export const ListTree = [["path", { d: "M8 5h13M13 12h8M13 19h8M3 10a2 2 0 0 0 2 2h3M3 5v12a2 2 0 0 0 2 2h3" }]];
        export const ListChecks = [["path", { d: "M13 5h8M13 12h8M13 19h8m-18-2 2 2 4-4M3 7l2 2 4-4" }]];
        export const ListX = [["path", { d: "M16 5H3M11 12H3M16 19H3M15.5 9.5l5 5M20.5 9.5l-5 5" }]];
        export const TextSearch = [["path", { d: "M21 5H3M10 12H3M10 19H3M21 19l-1.9-1.9" }], ["circle", { cx: "17", cy: "15", r: "3" }]];
        export const TriangleAlert = [["path", { d: "M10.3 2.9 1.8 17a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 2.9a2 2 0 0 0-3.4 0Z" }], ["path", { d: "M12 9v4" }], ["path", { d: "M12 17h.01" }]];
        export const Trash2 = [["path", { d: "M3 6h18" }], ["path", { d: "M8 6V4h8v2" }], ["path", { d: "M19 6l-1 15H6L5 6" }]];
        export const WrapText = [["path", { d: "M3 6h18" }], ["path", { d: "M3 12h15a3 3 0 1 1 0 6h-4" }], ["path", { d: "m16 16-2 2 2 2" }], ["path", { d: "M3 18h7" }]];
        export const Columns2 = [["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }], ["path", { d: "M12 3v18" }]];
        export const X = [["path", { d: "M18 6 6 18" }], ["path", { d: "m6 6 12 12" }]];
        export const Zap = [["path", { d: "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z" }]];
        export const PictureInPicture2 = [["path", { d: "M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4" }], ["rect", { width: "10", height: "7", x: "12", y: "13", rx: "2" }]];
        export const ZoomIn = [["circle", { cx: "11", cy: "11", r: "8" }], ["line", { x1: "21", x2: "16.65", y1: "21", y2: "16.65" }], ["line", { x1: "11", x2: "11", y1: "8", y2: "14" }], ["line", { x1: "8", x2: "14", y1: "11", y2: "11" }]];
        export function createElement(iconNode, attrs = {}) {
          const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          const baseAttrs = {
            xmlns: "http://www.w3.org/2000/svg",
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "2",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            ...attrs,
          };
          for (const [name, value] of Object.entries(baseAttrs)) {
            svg.setAttribute(name, String(value));
          }
          for (const [tag, childAttrs] of iconNode) {
            const child = document.createElementNS("http://www.w3.org/2000/svg", tag);
            for (const [name, value] of Object.entries(childAttrs)) {
              child.setAttribute(name, String(value));
            }
            svg.appendChild(child);
          }
          return svg;
        }
      `,
    });
  });
}

// Answers a pinned CDN URL from the installed package of the same version.
function packageAssetPath(packages, url) {
  const cdnPackage = packages.find(({ prefix }) => url.startsWith(prefix));
  if (!cdnPackage) {
    return null;
  }
  const file = `${cdnPackage.root}${url.slice(cdnPackage.prefix.length)}`;
  if (
    !file.startsWith(cdnPackage.root) ||
    file.includes("..") ||
    !existsSync(file)
  ) {
    return null;
  }
  return file;
}

function cdnContentType(file) {
  const extension = file.slice(file.lastIndexOf("."));
  return CDN_CONTENT_TYPES[extension] ?? "application/octet-stream";
}

function docxPreviewModule() {
  const source = readFileSync(
    `${installedPackageRoot("docx-preview")}dist/docx-preview.mjs`,
    "utf8",
  );
  const jszipImport = "import JSZip from 'jszip';";
  if (!source.includes(jszipImport)) {
    throw new Error("docx-preview no longer imports jszip the way jsDelivr's module is rebuilt here");
  }
  return source.replace(
    jszipImport,
    `import JSZip from "${cdnPackageUrl("jszip")}/+esm";`,
  );
}

// jszip ships only CommonJS and a UMD bundle, so its module default-exports
// what the bundle assigns to `module.exports`.
function jszipModule() {
  const bundle = readFileSync(`${installedPackageRoot("jszip")}dist/jszip.min.js`, "utf8");
  return [
    "const module = { exports: {} };",
    "const exports = module.exports;",
    bundle,
    "export default module.exports;",
  ].join("\n");
}

function installedPackageRoot(name) {
  return fileURLToPath(
    new URL(`../../../node_modules/${name}/`, import.meta.url),
  );
}

function cdnPackageUrl(name) {
  return `https://cdn.jsdelivr.net/npm/${name}@${installedPackageVersion(name)}`;
}

// The manifest is read from disk because a package's `exports` may not expose
// it to `require`.
function installedPackageVersion(name) {
  const manifest = JSON.parse(
    readFileSync(`${installedPackageRoot(name)}package.json`, "utf8"),
  );
  return manifest.version;
}
