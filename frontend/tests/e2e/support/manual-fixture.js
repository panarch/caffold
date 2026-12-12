import { crc32, deflateSync } from "node:zlib";
import {
  AGENT_MODELS_ROUTE,
  agentPermissionModes,
  fulfillAgentModels,
} from "./agent-catalog-fixture.js";
import { mockCaffoldUpdate, mockCodexStatus, mockCodexUpdates } from "./browser-defaults.js";
import {
  activeListTask,
  canonicalTaskState,
  installEventSourceMock,
} from "./task-fixtures.js";

// The user manual shows one sample workspace: a photo app called Lumen, its
// API, and a folder of launch notes. Every time is derived from MANUAL_NOW,
// which each scenario also fixes as the page clock.
export const MANUAL_NOW = Date.UTC(2026, 8, 24, 14, 30);

const REPOSITORY = "Workspace/lumen";
const API_REPOSITORY = "Workspace/lumen-api";
const NOTES_FOLDER = "Documents/launch";
const HEAD_SHA = "5d0c1e7a9b3f4c2d8e6a1b0c9d8e7f6a5b4c3d2e";

export const MANUAL_TASKS = {
  darkTheme: manualTask({
    threadId: "019d7a2c-5e41-7b90-a3f2-6c1e8d4b2f07",
    title: "Add a dark theme to Settings",
    worktree: managedWorktree("9f2c41d0-7a3e-4b19-8c52-d06e1f4a8b37", "dark-theme"),
    finishedAgoMs: 3 * 60_000,
    state: canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  }),
  flakyCheckout: manualTask({
    threadId: "019d7a31-0c8e-7d25-b6a4-93f0e2c7d518",
    title: "Fix the flaky checkout test",
    worktree: managedWorktree("4b7e90a2-1c5d-4f86-a3b0-e92d7c615f08", "fix/flaky-checkout"),
    finishedAgoMs: 26 * 60_000,
    state: canonicalTaskState("active", {
      activeFlags: ["waitingOnApproval"],
      turnId: "turn_manual_checkout",
      startedAtMs: MANUAL_NOW - 95_000,
      latestTurnStatus: "inProgress",
    }),
  }),
  uploadsReview: manualTask({
    threadId: "019d7a18-b2f6-7c03-8e59-4a7d1c0f6e92",
    title: "Review PR #214: resumable uploads",
    worktree: managedWorktree("c13d58ee-6f20-4a9b-b7e4-3d1c8a05f962", "review/resumable-uploads"),
    finishedAgoMs: 41 * 60_000,
    state: canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    unseen: true,
  }),
  pagination: manualTask({
    threadId: "019d79f4-6a1d-7e8b-9c30-d5b2a8e4f716",
    title: "Paginate the photos endpoint",
    worktree: {
      rootPath: API_REPOSITORY,
      repositoryRootPath: API_REPOSITORY,
      branch: "main",
      headSha: HEAD_SHA,
      relativeCwd: "",
      linked: false,
    },
    finishedAgoMs: 2 * 60 * 60_000,
    state: canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  }),
  announcement: manualTask({
    threadId: "019d7812-3e9b-7a46-b1d8-0f6c5a2e9d43",
    title: "Draft the launch announcement",
    worktree: null,
    cwd: NOTES_FOLDER,
    finishedAgoMs: 26 * 60 * 60_000,
    state: canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  }),
};

// The checkout Task as it looks before it asks for approval: still working,
// with a prompt the person sent into the running turn.
const RUNNING_CHECKOUT = manualTask({
  threadId: MANUAL_TASKS.flakyCheckout.threadId,
  title: MANUAL_TASKS.flakyCheckout.title,
  worktree: MANUAL_TASKS.flakyCheckout.worktree,
  finishedAgoMs: 26 * 60_000,
  state: canonicalTaskState("active", {
    turnId: "turn_manual_checkout",
    startedAtMs: MANUAL_NOW - 95_000,
    latestTurnStatus: "inProgress",
  }),
});

export const MANUAL_SECTION_ID = "section-lumen";

const ARCHIVED_TASKS = [
  {
    threadId: "019d6f0b-8d42-7e19-a6c5-2b90f3e7d184",
    title: "Compress thumbnails on upload",
    cwd: REPOSITORY,
    finishedAgoMs: 3 * 24 * 60 * 60_000,
  },
  {
    threadId: "019d6c55-2f7a-7b63-9e04-c8d1a6f5b320",
    title: "Raise the API rate limits",
    cwd: API_REPOSITORY,
    finishedAgoMs: 5 * 24 * 60 * 60_000,
  },
].map(({ threadId, title, cwd, finishedAgoMs }) => ({
  threadId, title, cwd, cwdPath: cwd, relativeCwd: "", worktree: null,
  conversationAvailable: true, repositoryPath: null,
  createdMs: MANUAL_NOW - finishedAgoMs - 20 * 60_000,
  updatedMs: MANUAL_NOW - finishedAgoMs,
  recencyMs: MANUAL_NOW - finishedAgoMs,
  lastCompletedMs: MANUAL_NOW - finishedAgoMs,
}));

function manualSections(checkout) {
  return [
    {
      id: MANUAL_SECTION_ID,
      name: REPOSITORY,
      repository: true,
      tasks: [MANUAL_TASKS.darkTheme, checkout, MANUAL_TASKS.uploadsReview],
    },
    {
      id: "section-lumen-api",
      name: API_REPOSITORY,
      repository: true,
      tasks: [MANUAL_TASKS.pagination],
    },
    {
      id: "section-launch",
      name: NOTES_FOLDER,
      repository: false,
      tasks: [MANUAL_TASKS.announcement],
    },
  ];
}

export const CAFFOLD_DECIDES = "caffold:decides";

// Fixes the clock, the appearance, and the agents every manual screenshot
// shares. Call it before any surface fixture.
export async function installManualDefaults(page, theme = "light") {
  await page.clock.setFixedTime(new Date(MANUAL_NOW));
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.addInitScript((theme) => {
    localStorage.setItem(
      "caffold:settings",
      JSON.stringify({
        themeMode: theme,
        uiTypefacePreset: "geist-sans",
        codeTypefacePreset: "geist-mono-nerd-font",
        interfaceScalePercent: 100,
        conversationTextPx: 14,
        codeTextPx: 13,
        fileSortMode: "folders-first",
      }),
    );
  }, theme);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, { json: MANUAL_AGENT_CATALOG }),
  );
  await page.route("**/api/agent/permissions*", (route) => {
    const url = new URL(route.request().url());
    const modes = agentPermissionModes(
      url.searchParams.get("provider") ?? "",
      url.searchParams.get("model") ?? "",
      MANUAL_AGENT_CATALOG,
    );
    return route.fulfill({ json: withCaffoldDecides(modes) });
  });
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({ json: manualCodexStatus() }),
  );
  await page.route(/\/api\/codex\/updates(?:\?|$)/, (route) =>
    route.fulfill({ json: mockCodexUpdates({
      installedVersion: "0.166.0", runningVersion: "0.166.0", latestVersion: "0.166.0",
    }) }),
  );
  // The manual shows a Caffold with nothing newer to install.
  await page.route(/\/api\/caffold\/update(?:\?|$)/, (route) =>
    route.fulfill({ json: mockCaffoldUpdate() }),
  );
}

// Current models as the agents listed them on 2026-11-05, one or two per
// provider. The manual keeps its own list so the shared test catalog's
// arbitrary samples never reach its images.
const MANUAL_AGENT_CATALOG = {
  models: [
    {
      provider: "codex",
      model: "gpt-6.1-sol",
      displayName: "GPT-6.1-Sol",
      description: "Latest workhorse model for coding and everyday work.",
      isDefault: true,
      defaultEffort: "low",
      efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
      speeds: [{ id: "priority", name: "Fast", description: null }],
      supportsAutoMode: false,
    },
    {
      provider: "codex",
      model: "gpt-6-astra",
      displayName: "GPT-6-Astra",
      description: "Frontier intelligence for the most demanding work.",
      isDefault: false,
      defaultEffort: "medium",
      efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
      speeds: [{ id: "priority", name: "Fast", description: null }],
      supportsAutoMode: false,
    },
    {
      provider: "claude",
      model: "opus",
      displayName: "Opus 5.5",
      description: "For complex work and everyday tasks",
      isDefault: true,
      defaultEffort: null,
      efforts: ["low", "medium", "high", "xhigh", "max"],
      speeds: [{ id: "fast", name: "Fast", description: null }],
      supportsAutoMode: true,
    },
    {
      provider: "claude",
      model: "haiku",
      displayName: "Haiku 5.5",
      description: "Fastest for quick answers",
      isDefault: false,
      defaultEffort: null,
      efforts: ["low", "medium", "high", "xhigh", "max"],
      speeds: [],
      supportsAutoMode: true,
    },
    {
      provider: "grok",
      model: "grok-4.7",
      displayName: "Grok 4.7",
      description: "SpaceXAI's latest frontier model",
      isDefault: true,
      defaultEffort: "xhigh",
      efforts: ["xhigh", "high", "medium", "low"],
      speeds: [],
      supportsAutoMode: true,
    },
    {
      provider: "antigravity",
      model: "gemini-3.8-flash",
      displayName: "Gemini 3.8 Flash",
      description: null,
      isDefault: true,
      defaultEffort: "high",
      efforts: ["low", "medium", "high"],
      speeds: [],
      supportsAutoMode: false,
    },
    {
      provider: "copilot",
      model: "mai-code-2-flash",
      displayName: "MAI Code 2 Flash",
      description: null,
      isDefault: false,
      defaultEffort: null,
      efforts: [],
      speeds: [],
      supportsAutoMode: false,
    },
  ],
  unavailable: [],
};

// The Tasks surface: the three Sections, two archived Tasks, each Task's
// conversation, the dark theme Task's plan and changes, and voice input ready
// to use. The checkout Task waits for an approval unless `runningCheckout`
// shows it still working.
export async function installManualTasks(page, { runningCheckout = false } = {}) {
  const checkout = runningCheckout ? RUNNING_CHECKOUT : MANUAL_TASKS.flakyCheckout;
  const sections = manualSections(checkout);
  const details = {
    [MANUAL_TASKS.darkTheme.threadId]: darkThemeDetail(),
    [checkout.threadId]: runningCheckout ? runningCheckoutDetail() : flakyCheckoutDetail(),
    [MANUAL_TASKS.uploadsReview.threadId]: uploadsReviewDetail(),
    [MANUAL_TASKS.pagination.threadId]: paginationDetail(),
    [MANUAL_TASKS.announcement.threadId]: emptyDetail(MANUAL_TASKS.announcement),
  };
  await page.exposeFunction(
    "__caffoldManualDetailBootstrap",
    (threadId) => details[threadId] ?? null,
  );
  await installEventSourceMock(page, {
    autoOpen: true,
    bootstrapFunctionKey: "__caffoldManualDetailBootstrap",
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        sections: sections.map((section) => ({
          ...section,
          tasks: section.tasks.map(activeListTask),
        })),
        unsectioned: [],
      },
    }),
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: ARCHIVED_TASKS, nextCursor: null } }),
  );
  await page.route(/\/api\/tasks\/(?!archived(?:[/?]|$))([^/?]+)(?:\?|$)/, (route) => {
    const threadId = decodeURIComponent(
      new URL(route.request().url()).pathname.split("/").at(-1),
    );
    const detail = details[threadId];
    return detail
      ? route.fulfill({ json: detail })
      : route.fulfill({ status: 404, json: { error: { code: "not_found" } } });
  });
  // Opening an unseen Task marks it seen, as the server does for a Task it has.
  await page.route(/\/api\/tasks\/([^/?]+)\/seen(?:\?|$)/, (route) => {
    const threadId = decodeURIComponent(
      new URL(route.request().url()).pathname.split("/").at(-2),
    );
    const task = details[threadId]?.task;
    return task
      ? route.fulfill({ json: { ...task, unseen: false } })
      : route.fulfill({ status: 404, json: { error: { code: "task_not_found" } } });
  });
  await page.route(/\/api\/current-plan(?:\?|$)/, (route) => {
    const path = new URL(route.request().url()).searchParams.get("path");
    return route.fulfill({
      json:
        path === MANUAL_TASKS.darkTheme.cwd
          ? DARK_THEME_PLAN
          : { status: "absent", watchPath: path, plan: null, problems: [] },
    });
  });
  await page.route(/\/api\/file(?:\?|$)/, (route) => {
    const path = new URL(route.request().url()).searchParams.get("path");
    const content = PLAN_DOCUMENTS[path];
    return content === undefined
      ? route.fallback()
      : route.fulfill({
          json: {
            path,
            name: path.split("/").at(-1),
            size: content.length,
            modifiedMs: MANUAL_NOW - 3 * 60_000,
            language: "Markdown",
            content,
          },
        });
  });
  await page.route(/\/api\/voice\/status(?:\?|$)/, (route) =>
    route.fulfill({
      json: { provider: "whisper", ready: true, maxRecordingSeconds: 300 },
    }),
  );
}

// The files sent with the uploads review prompt: a phone screenshot of an
// upload stuck at 99% and the upload log.
export const MANUAL_UPLOAD_PROMPT =
  "Review PR #214. With it, uploads from the phone stall at 99%; the screenshot and the log are attached.";
const UPLOAD_FOLDER = ".caffold/uploads/20260924-134012-k3v9";
const UPLOAD_SCREENSHOT = uploadScreenshotPng();
const UPLOAD_LOG = [
  "13:31:58 upload 7f3c started: 48 chunks",
  "13:32:07 chunk 47/48 acknowledged",
  "13:32:07 chunk 48/48 sent",
  "13:33:07 chunk 48/48 timed out",
].join("\n");

// Attaches the uploads review files to a Composer the two ways a person can:
// the screenshot pasted into the prompt, the log through Attach files.
export async function attachManualUploadFiles(form) {
  await form.locator("textarea[name='prompt']").evaluate((textarea, base64) => {
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const clipboard = new DataTransfer();
    clipboard.items.add(new File([bytes], "upload-stall.png", { type: "image/png" }));
    textarea.focus();
    textarea.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }),
    );
  }, UPLOAD_SCREENSHOT.toString("base64"));
  await form.locator("input[data-composer-file-input]").setInputFiles({
    name: "upload.log",
    mimeType: "text/plain",
    buffer: Buffer.from(UPLOAD_LOG),
  });
}

// A phone screen with one upload whose progress bar has stopped at 99%.
function uploadScreenshotPng() {
  const width = 180;
  const height = 390;
  const rectangles = [
    [0, 0, width, 44, [255, 255, 255]],
    [0, 44, width, 45, [223, 227, 234]],
    [16, 16, 72, 28, [58, 63, 74]],
    [16, 112, 164, 216, [255, 255, 255]],
    [28, 128, 128, 138, [58, 63, 74]],
    [28, 148, 92, 156, [150, 156, 168]],
    [28, 180, 152, 190, [223, 227, 234]],
    [28, 180, 151, 190, [22, 124, 92]],
    [132, 196, 152, 204, [150, 156, 168]],
  ];
  const row = width * 3 + 1;
  const pixels = Buffer.alloc(row * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = rectangles.findLast(
        ([left, top, right, bottom]) => x >= left && x < right && y >= top && y < bottom,
      )?.[4] ?? [244, 245, 247];
      pixels.set(color, y * row + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// The dark theme Task's repository: its uncommitted changes, the file Source
// shows whole, the refs Git Compare offers, and the Lumen repository on GitHub
// with one Pull Request.
export async function installManualRepository(page) {
  const task = MANUAL_TASKS.darkTheme;
  const repository = {
    rootPath: task.worktree.rootPath,
    branch: task.worktree.branch,
    dirty: true,
  };
  await page.route(/\/api\/git\/status(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        additions: 20,
        deletions: 2,
        files: WORKING_TREE_FILES.map((file) => ({
          path: file.path,
          status: file.status,
          category: file.untracked ? "untracked" : "unstaged",
          repoRelativePath: file.path,
          staged: false,
          unstaged: !file.untracked,
          untracked: Boolean(file.untracked),
        })),
      },
    }),
  );
  await page.route(/\/api\/git\/diff(?:\?|$)/, (route) => {
    const path = new URL(route.request().url()).searchParams.get("file") ??
      WORKING_TREE_FILES[0].path;
    const file = WORKING_TREE_FILES.find((candidate) => candidate.path === path) ??
      WORKING_TREE_FILES[0];
    return route.fulfill({
      json: {
        repository,
        path: file.path,
        repoRelativePath: file.path,
        kind: "HEAD",
        additions: file.additions,
        deletions: file.deletions,
        diff: file.diff,
        syntaxSpans: file.syntaxSpans ?? null,
      },
    });
  });
  await page.route(/\/api\/file(?:\?|$)/, (route) => {
    const path = new URL(route.request().url()).searchParams.get("path");
    const file = SOURCE_FILES.find((candidate) => candidate.path === path);
    return file
      ? route.fulfill({
          json: {
            path,
            name: file.path.split("/").at(-1),
            size: file.content.length,
            modifiedMs: MANUAL_NOW - 3 * 60_000,
            language: file.language,
            content: file.content,
            syntaxSpans: file.syntaxSpans,
            lineChanges: file.lineChanges,
          },
        })
      : route.fallback();
  });
  await page.route(/\/api\/git\/refs(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        refs: [
          { name: "main", kind: "local" },
          { name: "dark-theme", kind: "local" },
          { name: "origin/main", kind: "remote" },
          { name: "origin/release/2.4", kind: "remote" },
        ],
        currentRef: "dark-theme",
        defaultBaseRef: "origin/main",
        defaultHeadRef: "dark-theme",
      },
    }),
  );
  await page.route(/\/api\/git\/compare(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({
      json: {
        repository,
        baseRef: url.searchParams.get("base") || "origin/release/2.4",
        headRef: url.searchParams.get("head") || "origin/main",
        additions: 212,
        deletions: 58,
        files: COMPARE_FILES.map((file) => ({
          path: `${repository.rootPath}/${file.path}`,
          repoRelativePath: file.path,
          status: file.status,
        })),
      },
    });
  });
  await page.route(/\/api\/git\/compare-diff(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const requested = url.searchParams.get("file") ?? "";
    const file = COMPARE_FILES.find((candidate) =>
      requested.endsWith(candidate.path)) ?? COMPARE_FILES[0];
    return route.fulfill({
      json: {
        repository,
        path: `${repository.rootPath}/${file.path}`,
        repoRelativePath: file.path,
        kind: `${url.searchParams.get("base")}...${url.searchParams.get("head")}`,
        additions: file.additions,
        deletions: file.deletions,
        diff: file.diff,
        syntaxSpans: file.syntaxSpans ?? null,
      },
    });
  });
  await page.route(/\/api\/github\/status(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        github: GITHUB_REPOSITORY,
        ghAvailable: true,
        authenticated: true,
        issuesAvailable: true,
        pullsAvailable: true,
        message: null,
      },
    }),
  );
  await page.route(/\/api\/github\/pull(?:\?|$)/, (route) =>
    route.fulfill({ json: { repository, github: GITHUB_REPOSITORY, pull: UPLOADS_PULL } }),
  );
}

// The Notes a person keeps across Tasks, with one Note open.
// The dark theme Task's repository with its TypeScript language server, on
// and ready, off, or on but not installed on the host, and the places the
// server gives for `useThemePreference`.
export async function installManualLanguageServers(
  page,
  { enabled = true, installed = true } = {},
) {
  const root = MANUAL_TASKS.darkTheme.worktree.rootPath;
  const ready = enabled && installed;
  const server = {
    repositoryPath: root,
    repositoryBranch: MANUAL_TASKS.darkTheme.worktree.branch,
    language: "typescript",
    languageName: "TypeScript/JavaScript",
    extensions: ["ts", "mts", "cts", "tsx", "js", "mjs", "cjs", "jsx"],
    serverName: "typescript-language-server",
    state: ready ? "ready" : enabled ? "failed" : "off",
    ...(ready ? { memoryBytes: 412 * 1024 ** 2 } : {}),
    ...(enabled && !installed
      ? {
          failure: {
            kind: "notInstalled",
            installCommand: "npm install --global typescript-language-server typescript",
            checkCommand: "typescript-language-server --version",
          },
        }
      : {}),
  };
  const place = (file, line, character, text) => ({
    path: `${root}/${file}`,
    name: file.split("/").at(-1),
    line,
    character,
    length: "useThemePreference".length,
    text,
  });
  const definition = place(
    "src/styles/theme.ts",
    12,
    16,
    "export function useThemePreference(): [Theme, (theme: Theme) => void] {",
  );
  const references = [
    definition,
    place("src/settings/SettingsPage.tsx", 4, 9, 'import { useThemePreference } from "../styles/theme";'),
    place("src/settings/SettingsPage.tsx", 7, 28, "  const [theme, setTheme] = useThemePreference();"),
    place("src/settings/AppearancePreview.tsx", 9, 18, "  const [theme] = useThemePreference();"),
  ];
  await page.route(
    (url) => url.pathname === "/api/language-servers",
    (route) =>
      route.fulfill({
        json: {
          languages: [
            { id: "rust", name: "Rust", enabled: false, serverName: "rust-analyzer" },
            {
              id: "typescript",
              name: "TypeScript/JavaScript",
              enabled: true,
              serverName: server.serverName,
            },
          ],
        },
      }),
  );
  await page.route(
    (url) => url.pathname === "/api/language-servers/running",
    (route) =>
      route.fulfill({
        json: enabled
          ? { servers: [server], totalMemoryBytes: server.memoryBytes ?? 0 }
          : { servers: [], totalMemoryBytes: 0 },
      }),
  );
  // The manual's Working Tree names its files from Caffold's root, so the
  // repository answers as that root and holds them, also when a screen asks
  // to look again.
  await page.route(
    (url) =>
      url.pathname === "/api/language-servers/repository" ||
      url.pathname === "/api/language-servers/repository/check",
    (route) => route.fulfill({ json: { path: "", enabled, servers: [server] } }),
  );
  await page.route(
    (url) => url.pathname === "/api/language-servers/definition",
    (route) => route.fulfill({ json: { places: [definition] } }),
  );
  await page.route(
    (url) => url.pathname === "/api/language-servers/references",
    (route) => route.fulfill({ json: { places: references } }),
  );
}

export async function installManualNotes(page) {
  await page.route(/\/api\/notes(?:\?|$)/, (route) => {
    const directoryId = new URL(route.request().url()).searchParams.get("directoryId");
    return route.fulfill({ json: NOTES_TREE[directoryId ?? ""] ?? { directories: [], notes: [] } });
  });
  await page.route(/\/api\/notes\/[^/?]+(?:\?|$)/, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1));
    const note = NOTES[id];
    return note
      ? route.fulfill({ json: note })
      : route.fulfill({
          status: 404,
          json: { error: { code: "note_not_found", message: "That Note no longer exists." } },
        });
  });
}

export const MANUAL_NOTE_ID = "note-theme-tokens";

export async function installManualSettings(page) {
  await page.route(/\/api\/tailscale\/status(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        state: "ready",
        reasonCode: "serveReady",
        diagnosticMessage: "Caffold is available through Tailscale Serve.",
        tailnetUrl: MANUAL_TAILNET_URL,
        canManage: true,
      },
    }),
  );
  await page.route("**/api/voice/settings", (route) =>
    route.fulfill({
      json: {
        selected: "whisper",
        whisper: {
          model: "large-v3-turbo",
          revision: "5359861c739e955e79d9a303bcbc70fb988958b1",
          bytes: 1_624_555_275,
          installed: true,
          loaded: true,
          downloading: false,
          downloadError: null,
        },
        openai: { model: "gpt-transcribe", keyConfigured: false },
        gemini: { model: "gemini-transcribe-1", keyConfigured: false },
        grok: { model: "grok-voice-transcribe-2.0", keyConfigured: false },
        keywords: [],
      },
    }),
  );
  // Two presets downloaded and one font uploaded, so each kind of row shows.
  await page.route("**/api/fonts", (route) =>
    route.fulfill({
      json: {
        presets: [
          { id: "inter", name: "Inter", role: "interface", nerdFont: false, source: "rsms/inter v4.1", bytes: 352_240, downloadBytes: 356_620, state: "absent" },
          { id: "pretendard", name: "Pretendard", role: "interface", nerdFont: false, source: "orioncactus/pretendard v1.3.9", bytes: 2_057_688, downloadBytes: 2_062_107, state: "present" },
          { id: "d2-coding", name: "D2 Coding", role: "code", nerdFont: false, source: "naver/d2-coding-font 9d6f055", bytes: 3_079_708, downloadBytes: 3_084_219, state: "absent" },
          { id: "jetbrains-mono", name: "JetBrains Mono", role: "code", nerdFont: false, source: "JetBrains/JetBrainsMono v2.304", bytes: 186_752, downloadBytes: 191_151, state: "present" },
          { id: "jetbrains-mono-nerd-font", name: "JetBrainsMono Nerd Font", role: "code", nerdFont: true, source: "ryanoasis/nerd-fonts v3.5.1", bytes: 5_150_264, downloadBytes: 5_154_663, state: "absent" },
        ],
        uploads: [
          {
            id: "upload-6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f",
            name: "Iosevka Term",
            roles: ["code"],
            variable: false,
            missing: null,
            bytes: 1_257_472,
          },
        ],
      },
    }),
  );
  await page.route("**/api/decision-model/settings", (route) =>
    route.fulfill({
      json: {
        selected: "jev",
        criteria: MANUAL_DECISION_MODEL_RULES,
        jev: { keyConfigured: true, lastCheck: { ok: true, message: null } },
        openai: { keyConfigured: false, lastCheck: null },
      },
    }),
  );
}

export const MANUAL_SERVER_NAME = "Caffold - Mac Studio";

// A host named and given the Blue icon before its apps are installed. Health
// answers the same, as the server's does, so Caffold's mark is Blue too.
export async function installManualServerName(page) {
  const icons = [
    "Default", "Red", "Orange", "Gold", "Lime", "Green",
    "Teal", "Sky", "Blue", "Violet", "Purple", "Pink",
  ].map((label) => ({ id: label.toLowerCase(), label }));
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({ json: { name: MANUAL_SERVER_NAME, icon: "blue", icons } }),
  );
  await page.route(/\/api\/health(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    return route.fulfill({
      response,
      json: { ...(await response.json()), serverName: MANUAL_SERVER_NAME, serverIcon: "blue" },
    });
  });
}

// This browser already allowed notifications and is subscribed, beside a
// phone that is subscribed too.
export async function installManualNotifications(page) {
  const clientId = "7c2e4b1a-0d9f-4e58-9a3c-5b6d7e8f9a01";
  await page.addInitScript((id) => {
    localStorage.setItem("caffold:push-client-id", id);
    const subscription = {
      endpoint: "https://push.example.test/studio-mac",
      expirationTime: null,
      toJSON() {
        return { keys: { p256dh: "browser-public", auth: "browser-auth" } };
      },
      async unsubscribe() {
        return true;
      },
    };
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: class {
        static get permission() {
          return "granted";
        }

        static async requestPermission() {
          return "granted";
        }
      },
    });
    Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", {
      configurable: true,
      get: () => ({
        async getSubscription() {
          return subscription;
        },
        async subscribe() {
          return subscription;
        },
      }),
    });
  }, clientId);
  const updatedAtMs = MANUAL_NOW - 3 * 24 * 60 * 60_000;
  await page.route(/\/api\/push\/(?:config|installations)/, (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname === "/api/push/config") {
      return route.fulfill({ json: { publicKey: "BEl6Q2FmZm9sZC10ZXN0LWtleQ" } });
    }
    if (request.method() === "GET") {
      return route.fulfill({
        json: {
          currentState: "subscribed",
          installations: [
            {
              clientId: "3f1a9c2e-6b4d-4c8e-8f7a-1d2e3f4a5b6c",
              installationLabel: "Chrome on Android · phone",
              createdAtMs: updatedAtMs,
              updatedAtMs,
            },
          ],
        },
      });
    }
    if (request.method() === "PUT") {
      return route.fulfill({
        json: {
          clientId,
          installationLabel: "Chrome on macOS · studio-mac",
          createdAtMs: updatedAtMs,
          updatedAtMs,
        },
      });
    }
    return route.fulfill({ status: 204 });
  });
}

export const MANUAL_TAILNET_URL = "https://studio-mac.tail7c2e.ts.net/";

export const MANUAL_DECISION_MODEL_RULES = [
  "Anything that reads or writes inside the working directory is fine.",
  "Ask me before anything that pushes to a remote or publishes a package.",
].join("\n");

function manualTask({ threadId, title, worktree, cwd, finishedAgoMs, state, unseen = false }) {
  const finishedMs = MANUAL_NOW - finishedAgoMs;
  const root = worktree?.rootPath ?? cwd;
  return {
    id: threadId,
    threadId,
    ...state,
    title,
    preview: title,
    cwd: root,
    cwdPath: root,
    relativeCwd: "",
    worktree,
    createdMs: finishedMs - 20 * 60_000,
    updatedMs: finishedMs,
    recencyMs: finishedMs,
    lastCompletedMs: state.threadStatus.type === "idle" ? finishedMs : null,
    lastEventSummary: title,
    unseen,
  };
}

function managedWorktree(id, branch) {
  return {
    rootPath: `Library/Application Support/Caffold/data/worktrees/${id}`,
    repositoryRootPath: REPOSITORY,
    branch,
    headSha: HEAD_SHA,
    relativeCwd: "",
    linked: true,
  };
}

function withCaffoldDecides(modes) {
  const reviewed = {
    mode: CAFFOLD_DECIDES,
    label: "Caffold decides",
    description: "Asks about everything. Jev allows the routine ones.",
    allowed: true,
    dangerous: false,
  };
  const options = [...modes.options];
  const dangerous = options.findIndex((option) => option.dangerous);
  options.splice(dangerous < 0 ? options.length : dangerous, 0, reviewed);
  return { ...modes, options };
}

function manualCodexStatus() {
  const status = mockCodexStatus();
  const resetsIn = (minutes) => Math.floor((MANUAL_NOW + minutes * 60_000) / 1000);
  return {
    ...status,
    readiness: {
      ...status.readiness,
      minimumSupportedVersion: "0.155.1",
      detectedExecutable: { path: "/Users/sam/.local/bin/codex", version: "0.162.1" },
      managedExecutable: {
        path: "/Users/sam/.codex/packages/app-server-daemon/current/bin/codex",
        version: "0.166.0",
      },
      runningAppServerVersion: "0.166.0",
    },
    daemon: {
      ...status.daemon,
      managedCodexPath: "/Users/sam/.codex/packages/app-server-daemon/current/bin/codex",
      managedCodexVersion: "0.166.0",
      socketPath: "/Users/sam/.codex/app-server-control/app-server-control.sock",
      cliVersion: "0.162.1",
      appServerVersion: "0.166.0",
    },
    account: { accountType: "chatgpt", email: "sam@example.com", planType: "pro" },
    rateLimits: {
      ...status.rateLimits,
      rateLimits: {
        primary: { usedPercent: 42, resetsAt: resetsIn(134), windowDurationMins: 300 },
        secondary: { usedPercent: 18, resetsAt: resetsIn(4 * 24 * 60 + 90), windowDurationMins: 10080 },
        credits: { hasCredits: true, unlimited: false, balance: "1250.75" },
      },
      rateLimitResetCredits: {
        availableCount: 2,
        credits: [
          {
            id: "reset-october",
            status: "available",
            title: "Rate-limit reset",
            expiresAt: Math.floor((MANUAL_NOW + 12 * 24 * 60 * 60_000) / 1000),
          },
          {
            id: "reset-november",
            status: "available",
            title: "Rate-limit reset",
            expiresAt: Math.floor((MANUAL_NOW + 43 * 24 * 60 * 60_000) / 1000),
          },
        ],
      },
    },
  };
}

function detailFor(task, overrides = {}) {
  return {
    workspaceAccess: { mode: "readWrite", ownerTaskId: task.threadId },
    threadId: task.threadId,
    provider: "codex",
    syncState: "ready",
    revision: 3,
    eventRevision: 3,
    task,
    events: [],
    fileLinks: [],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
    historyLoading: false,
    permissionMode: "approveForMe",
    model: "gpt-6-astra",
    reasoningEffort: "high",
    speed: "default",
    context: { usedTokens: 84_120, windowTokens: 258_400 },
    ...overrides,
  };
}

function emptyDetail(task) {
  return detailFor(task);
}

function event(threadId, anchorMs, id, type, summary, payload) {
  return { id, threadId, type, summary, payload, position: { anchorMs, index: 0 } };
}

function darkThemeDetail() {
  const task = MANUAL_TASKS.darkTheme;
  const turnId = "turn_manual_dark_theme";
  const start = task.updatedMs - 5 * 60_000;
  const at = (seconds) => start + seconds * 1000;
  return detailFor(task, {
    events: [
      event(task.threadId, at(0), "dark-theme-prompt", "user_message", "User prompt", {
        turnId,
        text:
          "Add a dark theme to the Settings page. Follow the system setting by default, " +
          "let people override it, and add tests.",
      }),
      event(task.threadId, at(20), "dark-theme-progress", "assistant_message", "Assistant response", {
        turnId,
        phase: "progress",
        text:
          "I'll add a theme preference, apply it through the existing CSS variables, " +
          "and cover both the system default and an override in the settings tests.",
      }),
      event(task.threadId, at(230), "dark-theme-tests", "command_execution", "Command completed", {
        turnId,
        itemId: "dark-theme-tests",
        command: "npm test -- settings",
        cwd: task.cwd,
        status: "completed",
        exitCode: 0,
        durationMs: 6_210,
        output: " ✓ tests/settings/theme.test.ts (6 tests)\n ✓ tests/settings/settings-page.test.ts (17 tests)\n\n Test Files  2 passed (2)\n      Tests  23 passed (23)",
      }),
      event(task.threadId, at(250), "dark-theme-files", "file_change", "Files changed", {
        turnId,
        status: "completed",
        paths: WORKING_TREE_FILES.map((file) => file.path),
      }),
      event(task.threadId, at(290), "dark-theme-answer", "assistant_message", "Assistant response", {
        turnId,
        phase: "final",
        text: [
          "## Dark theme is ready to review",
          "",
          "Settings now has an **Appearance** choice:",
          "",
          "- **System** follows the operating system and is the default;",
          "- **Light** and **Dark** override it and are remembered in the browser.",
          "",
          "Every page takes its colors from the existing CSS variables, so the whole app follows the choice. `npm test -- settings` passes all 23 tests.",
          "",
          "Open **Working Tree** to review the four changed files.",
        ].join("\n"),
      }),
      event(task.threadId, at(300), "dark-theme-complete", "turn_completed", "Turn completed", {
        turnId,
        status: "completed",
      }),
    ],
  });
}

// The pagination Task runs under Caffold decides, and both of its prompts say
// what the agent may do.
const PAGINATION_PROMPTS = [
  {
    atMs: MANUAL_TASKS.pagination.updatedMs - 25 * 60_000,
    text:
      "Paginate GET /photos with a cursor. You can run the API tests and local " +
      "migrations without asking, but never touch config/production.yml.",
  },
  {
    atMs: MANUAL_TASKS.pagination.updatedMs - 12 * 60_000,
    text: "You can also reset the local database if a migration fails.",
  },
];
function paginationDetail() {
  const task = MANUAL_TASKS.pagination;
  const [first, second] = PAGINATION_PROMPTS;
  return detailFor(task, {
    permissionMode: CAFFOLD_DECIDES,
    events: [
      event(task.threadId, first.atMs, "pagination-prompt", "user_message", "User prompt", {
        turnId: "turn_manual_pagination_1",
        text: first.text,
      }),
      event(task.threadId, first.atMs + 600_000, "pagination-first-answer", "assistant_message", "Assistant response", {
        turnId: "turn_manual_pagination_1",
        phase: "final",
        text: "`GET /photos` now takes `cursor` and `limit` and returns `nextCursor`. One migration adds an index on `(created_at, id)`.",
      }),
      event(task.threadId, first.atMs + 610_000, "pagination-first-complete", "turn_completed", "Turn completed", {
        turnId: "turn_manual_pagination_1",
        status: "completed",
      }),
      event(task.threadId, second.atMs, "pagination-steer", "user_message", "User prompt", {
        turnId: "turn_manual_pagination_2",
        text: second.text,
      }),
      event(task.threadId, task.updatedMs - 60_000, "pagination-second-answer", "assistant_message", "Assistant response", {
        turnId: "turn_manual_pagination_2",
        phase: "final",
        text: "The migration applies cleanly after a reset, and the API tests pass.",
      }),
      event(task.threadId, task.updatedMs, "pagination-second-complete", "turn_completed", "Turn completed", {
        turnId: "turn_manual_pagination_2",
        status: "completed",
      }),
    ],
  });
}

function uploadsReviewDetail() {
  const task = MANUAL_TASKS.uploadsReview;
  const turnId = "turn_manual_uploads_review";
  const start = task.updatedMs - 9 * 60_000;
  const at = (seconds) => start + seconds * 1000;
  const text = [
    MANUAL_UPLOAD_PROMPT,
    "",
    "Attached files:",
    `- ${UPLOAD_FOLDER}/upload-stall.png`,
    `- ${UPLOAD_FOLDER}/upload.log`,
  ].join("\n");
  return detailFor(task, {
    events: [
      event(task.threadId, at(0), "uploads-prompt", "user_message", "User prompt", {
        turnId,
        text,
        content: [
          { type: "text", text },
          {
            type: "image",
            url: `data:image/png;base64,${UPLOAD_SCREENSHOT.toString("base64")}`,
            name: "upload-stall.png",
          },
        ],
      }),
      event(task.threadId, at(520), "uploads-answer", "assistant_message", "Assistant response", {
        turnId,
        phase: "final",
        text: [
          "## The last chunk is never acknowledged",
          "",
          "The log shows chunk 48 sent and then timing out. PR #214 waits for an acknowledgement of the final chunk, but the server answers the final chunk with `201 Created`, which the client does not count as one.",
          "",
          "Treat `201` like `200` for the final chunk, and add a test for a file whose size is an exact multiple of the chunk size.",
        ].join("\n"),
      }),
      event(task.threadId, at(540), "uploads-complete", "turn_completed", "Turn completed", {
        turnId,
        status: "completed",
      }),
    ],
  });
}

function flakyCheckoutDetail() {
  const task = MANUAL_TASKS.flakyCheckout;
  const turnId = task.activeTurn.id;
  const start = task.activeTurn.startedAtMs;
  const at = (seconds) => start + seconds * 1000;
  return detailFor(task, {
    events: [
      event(task.threadId, at(0), "checkout-prompt", "user_message", "User prompt", {
        turnId,
        text: "The checkout test fails about one run in ten on CI. Find out why and fix it.",
      }),
      event(task.threadId, at(40), "checkout-progress", "assistant_message", "Assistant response", {
        turnId,
        phase: "progress",
        text:
          "The test clicks **Pay** before the address form finishes validating. " +
          "It now waits for the validated state. I'd like to run it 20 times to confirm the flake is gone.",
      }),
      event(task.threadId, at(55), "checkout-files", "file_change", "Files changed", {
        turnId,
        status: "completed",
        paths: ["tests/e2e/checkout.spec.ts"],
      }),
      event(task.threadId, at(60), "approval_requested:checkout-repeat", "approval_requested", "Command approval requested", {
        turnId,
        itemId: "checkout-repeat",
        approvalId: "checkout-repeat",
        title: "Command approval requested",
        reason: "Repeat the checkout test to confirm the fix",
        command: "npx playwright test tests/e2e/checkout.spec.ts --repeat-each=20",
        cwd: task.cwd,
        decisions: ["allow", "allowForSession", "deny", "denyAndStop"],
      }),
    ],
  });
}

function runningCheckoutDetail() {
  const task = RUNNING_CHECKOUT;
  const turnId = task.activeTurn.id;
  const start = task.activeTurn.startedAtMs;
  const at = (seconds) => start + seconds * 1000;
  return detailFor(task, {
    events: [
      event(task.threadId, at(0), "checkout-prompt", "user_message", "User prompt", {
        turnId,
        text: "The checkout test fails about one run in ten on CI. Find out why and fix it.",
      }),
      event(task.threadId, at(40), "checkout-progress", "assistant_message", "Assistant response", {
        turnId,
        phase: "progress",
        text:
          "The test clicks **Pay** before the address form finishes validating. " +
          "It now waits for the validated state; running it 20 times to confirm the flake is gone.",
      }),
      event(task.threadId, at(55), "checkout-files", "file_change", "Files changed", {
        turnId,
        status: "completed",
        paths: ["tests/e2e/checkout.spec.ts"],
      }),
      event(task.threadId, at(80), "checkout-steer", "user_message", "User prompt", {
        turnId,
        text: "Run it in WebKit too before you finish.",
      }),
    ],
  });
}

const DARK_THEME_PLAN_ROOT = `${MANUAL_TASKS.darkTheme.cwd}/.caffold/plans/current`;

const PLAN_DOCUMENTS = {
  [`${DARK_THEME_PLAN_ROOT}/PLAN.md`]: [
    "# Dark theme for Settings",
    "",
    "Follow the system setting by default and let people override it with Light",
    "or Dark. Apply the choice through the existing CSS variables so every page",
    "follows it, and remember it in the browser.",
    "",
  ].join("\n"),
  [`${DARK_THEME_PLAN_ROOT}/CHECKLIST.md`]: [
    "- [x] Add a theme preference with System, Light, and Dark",
    "- [x] Apply the theme through the existing CSS variables",
    "- [x] Add the Appearance choice to Settings",
    "- [x] Test the system default and an override",
    "- [x] Run the settings test suite",
    "",
  ].join("\n"),
};

const DARK_THEME_PLAN = {
  status: "ready",
  watchPath: DARK_THEME_PLAN_ROOT,
  plan: {
    title: "Dark theme for Settings",
    completed: 5,
    total: 5,
    planDocument: planDocument("PLAN.md"),
    checklistDocument: planDocument("CHECKLIST.md"),
  },
  problems: [],
};

function planDocument(name) {
  const path = `${DARK_THEME_PLAN_ROOT}/${name}`;
  return {
    path,
    name,
    size: PLAN_DOCUMENTS[path].length,
    modifiedMs: MANUAL_NOW - 3 * 60_000,
  };
}

const WORKING_TREE_FILES = [
  {
    path: "src/settings/SettingsPage.tsx",
    status: "M",
    additions: 8,
    deletions: 1,
    diff: [
      "diff --git a/src/settings/SettingsPage.tsx b/src/settings/SettingsPage.tsx",
      "index 3a41c7e..8d2f0b9 100644",
      "--- a/src/settings/SettingsPage.tsx",
      "+++ b/src/settings/SettingsPage.tsx",
      "@@ -1,13 +1,20 @@",
      " import { AccountSection } from \"./AccountSection\";",
      " import { NotificationSection } from \"./NotificationSection\";",
      "+import { ThemePicker } from \"./ThemePicker\";",
      "+import { useThemePreference } from \"../styles/theme\";",
      " ",
      " export function SettingsPage() {",
      "+  const [theme, setTheme] = useThemePreference();",
      "+",
      "   return (",
      "     <main className=\"settings\">",
      "-      <h1>Settings</h1>",
      "+      <h1 className=\"settings-title\">Settings</h1>",
      "       <AccountSection />",
      "+      <section aria-labelledby=\"appearance-title\">",
      "+        <h2 id=\"appearance-title\">Appearance</h2>",
      "+        <ThemePicker value={theme} onChange={setTheme} />",
      "+      </section>",
      "       <NotificationSection />",
      "     </main>",
      "   );",
      " }",
    ].join("\n"),
    // The spans the server sends for this diff; see caffold/src/fs/syntax.rs.
    syntaxSpans: [
      null,
      null,
      null,
      null,
      null,
      [[0,  6,  1],  [26,  4,  1],  [31,  18,  3]],
      [[0,  6,  1],  [31,  4,  1],  [36,  23,  3]],
      [[0,  6,  1],  [23,  4,  1],  [28,  15,  3]],
      [[0,  6,  1],  [30,  4,  1],  [35,  17,  3]],
      [],
      [[0,  6,  1],  [7,  8,  1],  [16,  12,  4]],
      [[2,  5,  1],  [28,  18,  4]],
      [],
      [[2,  6,  1]],
      [[5,  4,  1],  [10,  9,  2],  [20,  10,  3]],
      [[7,  2,  1],  [20,  2,  1]],
      [[7,  2,  1],  [10,  9,  2],  [20,  16,  3],  [47,  2,  1]],
      [[7,  14,  5]],
      [[7,  7,  1],  [15,  15,  2],  [31,  18,  3]],
      [[9,  2,  1],  [12,  2,  2],  [15,  18,  3],  [46,  2,  1]],
      [[9,  11,  5],  [21,  5,  2],  [35,  8,  2]],
      [[8,  7,  1]],
      [[7,  19,  5]],
      [[6,  4,  1]],
      [],
      [],
    ],
  },
  {
    path: "src/settings/ThemePicker.tsx",
    status: "A",
    untracked: true,
    additions: 7,
    deletions: 0,
    diff: newFileDiff("src/settings/ThemePicker.tsx", [
      "type Theme = \"system\" | \"light\" | \"dark\";",
      "",
      "const OPTIONS: { value: Theme; label: string }[] = [",
      "  { value: \"system\", label: \"System\" },",
      "  { value: \"light\", label: \"Light\" },",
      "  { value: \"dark\", label: \"Dark\" },",
      "];",
    ]),
  },
  {
    path: "src/styles/theme.css",
    status: "M",
    additions: 2,
    deletions: 1,
    diff: [
      "diff --git a/src/styles/theme.css b/src/styles/theme.css",
      "--- a/src/styles/theme.css",
      "+++ b/src/styles/theme.css",
      "@@ -1,4 +1,5 @@",
      "-:root {",
      "+:root,",
      "+:root[data-theme=\"light\"] {",
      "   --surface: #ffffff;",
      "   --text: #1d1d1f;",
      " }",
    ].join("\n"),
  },
  {
    path: "tests/settings/theme.test.ts",
    status: "A",
    untracked: true,
    additions: 3,
    deletions: 0,
    diff: newFileDiff("tests/settings/theme.test.ts", [
      "import { renderSettings } from \"./render\";",
      "",
      "test(\"follows the system setting by default\", async () => {",
    ]),
  },
];

// The files Source shows whole, colored as the server colors them and marked
// where they differ from HEAD. `theme.css` begins with the lines its diff
// changes; the rest of it is the stylesheet those lines head.
const SOURCE_FILES = [
  {
    path: "src/styles/theme.css",
    language: "CSS",
    content: [
      ":root,",
      ":root[data-theme=\"light\"] {",
      "  --surface: #ffffff;",
      "  --text: #1d1d1f;",
      "}",
      "",
      "*,",
      "*::before,",
      "*::after {",
      "  box-sizing: border-box;",
      "}",
      "",
      "body {",
      "  margin: 0;",
      "  background: var(--surface);",
      "  color: var(--text);",
      "  font-family: system-ui, sans-serif;",
      "  line-height: 1.5;",
      "}",
      "",
      ".settings {",
      "  display: grid;",
      "  gap: 1.5rem;",
      "  max-width: 40rem;",
      "  margin: 0 auto;",
      "  padding: 2rem 1.5rem;",
      "}",
      "",
      ".settings h1 {",
      "  margin: 0;",
      "  font-size: 1.75rem;",
      "}",
      "",
      ".settings section {",
      "  display: grid;",
      "  gap: 0.75rem;",
      "  padding: 1rem 1.25rem;",
      "  border: 1px solid color-mix(in srgb, var(--text) 15%, transparent);",
      "  border-radius: 12px;",
      "}",
      "",
      ".settings h2 {",
      "  margin: 0;",
      "  font-size: 1.125rem;",
      "}",
      "",
      "button {",
      "  padding: 0.375rem 0.875rem;",
      "  border: 1px solid color-mix(in srgb, var(--text) 20%, transparent);",
      "  border-radius: 999px;",
      "  background: transparent;",
      "  color: inherit;",
      "  font: inherit;",
      "}",
    ].join("\n") + "\n",
    syntaxSpans: [
      [],
      [[6, 10, 2], [17, 7, 3]],
      [[2, 9, 5], [13, 7, 2]],
      [[2, 6, 5], [10, 7, 2]],
      [],
      [],
      [[0, 1, 1]],
      [[0, 1, 1]],
      [[0, 1, 1]],
      [[2, 10, 5]],
      [],
      [],
      [[0, 4, 1]],
      [[2, 6, 5], [10, 1, 2]],
      [[2, 10, 5], [14, 3, 4], [18, 9, 5]],
      [[2, 5, 5], [9, 3, 4], [13, 6, 5]],
      [[2, 11, 5]],
      [[2, 11, 5], [15, 3, 2]],
      [],
      [],
      [[0, 9, 2]],
      [[2, 7, 5]],
      [[7, 6, 2]],
      [[2, 9, 5], [13, 5, 2]],
      [[2, 6, 5], [10, 1, 2]],
      [[2, 7, 5], [11, 4, 2], [16, 6, 2]],
      [],
      [],
      [[0, 9, 2], [10, 2, 1]],
      [[2, 6, 5], [10, 1, 2]],
      [[2, 9, 5], [13, 7, 2]],
      [],
      [],
      [[0, 9, 2], [10, 7, 1]],
      [[2, 7, 5]],
      [[7, 7, 2]],
      [[2, 7, 5], [11, 4, 2], [16, 7, 2]],
      [[2, 6, 5], [10, 3, 2], [39, 3, 4], [43, 6, 5], [51, 3, 2]],
      [[2, 13, 5], [17, 4, 2]],
      [],
      [],
      [[0, 9, 2], [10, 2, 1]],
      [[2, 6, 5], [10, 1, 2]],
      [[2, 9, 5], [13, 8, 2]],
      [],
      [],
      [[0, 6, 1]],
      [[2, 7, 5], [11, 8, 2], [20, 8, 2]],
      [[2, 6, 5], [10, 3, 2], [39, 3, 4], [43, 6, 5], [51, 3, 2]],
      [[2, 13, 5], [17, 5, 2]],
      [[2, 10, 5]],
      [[2, 5, 5]],
      [[2, 4, 5]],
      [],
    ],
    lineChanges: { added: [[1, 2]], removedAfter: [0] },
  },
];

function newFileDiff(path, lines) {
  return [
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join("\n");
}

const COMPARE_FILES = [
  {
    path: "src/uploads/ResumableUpload.ts",
    status: "A",
    additions: 148,
    deletions: 0,
    diff: newFileDiff("src/uploads/ResumableUpload.ts", [
      "export class ResumableUpload {",
      "  constructor(private file: File, private chunkSize = 5 * 1024 * 1024) {}",
      "",
      "  async resume(offset: number) {",
      "    for (let start = offset; start < this.file.size; start += this.chunkSize) {",
      "      await this.send(this.file.slice(start, start + this.chunkSize), start);",
      "    }",
      "  }",
    ]),
  },
  {
    path: "src/uploads/UploadButton.tsx",
    status: "M",
    additions: 38,
    deletions: 41,
    diff: [
      "diff --git a/src/uploads/UploadButton.tsx b/src/uploads/UploadButton.tsx",
      "--- a/src/uploads/UploadButton.tsx",
      "+++ b/src/uploads/UploadButton.tsx",
      "@@ -12,9 +12,10 @@ export function UploadButton({ onUploaded }: Props) {",
      "   async function upload(file: File) {",
      "-    const response = await fetch(\"/api/photos\", { method: \"POST\", body: file });",
      "-    onUploaded(await response.json());",
      "+    const upload = new ResumableUpload(file);",
      "+    await upload.resume(await upload.acknowledgedOffset());",
      "+    onUploaded(await upload.result());",
      "   }",
    ].join("\n"),
    syntaxSpans: [
      null,
      null,
      null,
      null,
      [[2,  5,  1],  [8,  8,  1],  [17,  6,  4],  [30,  4,  5]],
      [[4,  5,  1],  [21,  5,  1],  [27,  5,  4],  [33,  13,  3],  [58,  6,  3]],
      [[4,  10,  4],  [15,  5,  1],  [30,  4,  4]],
      [[4,  5,  1],  [19,  3,  1],  [23,  15,  4]],
      [[4,  5,  1],  [17,  6,  4],  [24,  5,  1],  [37,  18,  4]],
      [[4,  10,  4],  [15,  5,  1],  [28,  6,  4]],
      [],
    ],
  },
  {
    path: "src/settings/SettingsPage.tsx",
    status: "M",
    additions: 26,
    deletions: 17,
    diff: WORKING_TREE_FILES[0].diff,
    syntaxSpans: WORKING_TREE_FILES[0].syntaxSpans,
  },
];

const GITHUB_REPOSITORY = {
  owner: "lumen-photos",
  name: "lumen",
  nameWithOwner: "lumen-photos/lumen",
  url: "https://github.com/lumen-photos/lumen",
};

const UPLOADS_PULL = {
  number: 214,
  title: "Resume interrupted photo uploads",
  state: "OPEN",
  draft: false,
  author: "mira-k",
  labels: ["uploads"],
  comments: 1,
  reviews: 1,
  commits: 3,
  additions: 186,
  deletions: 41,
  changedFiles: 2,
  baseRefName: "main",
  baseRefOid: "1e9b2c4d6f8a0b1c2d3e4f5a6b7c8d9e0f1a2b3c",
  baseRepository: { nameWithOwner: GITHUB_REPOSITORY.nameWithOwner, url: GITHUB_REPOSITORY.url },
  headRefName: "resumable-uploads",
  headRefOid: "7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b",
  headRepository: { nameWithOwner: GITHUB_REPOSITORY.nameWithOwner, url: GITHUB_REPOSITORY.url },
  body:
    "Large uploads restart from zero when the connection drops. This sends each photo in " +
    "5 MB chunks and resumes from the last acknowledged chunk.\n\n" +
    "- Adds `ResumableUpload`\n- Uses it from `UploadButton`\n- Keeps the old path for files under 5 MB",
  bodyHtml:
    "<p>Large uploads restart from zero when the connection drops. This sends each photo in " +
    "5 MB chunks and resumes from the last acknowledged chunk.</p>" +
    "<ul><li>Adds <code>ResumableUpload</code></li><li>Uses it from <code>UploadButton</code></li>" +
    "<li>Keeps the old path for files under 5 MB</li></ul>",
  createdAt: "2026-09-23T09:12:00Z",
  updatedAt: "2026-09-24T11:40:00Z",
  url: `${GITHUB_REPOSITORY.url}/pull/214`,
  conversationComments: [
    {
      author: "sam-dev",
      body: "Could we keep the chunk size configurable for slow connections?",
      bodyHtml: "<p>Could we keep the chunk size configurable for slow connections?</p>",
      createdAt: "2026-09-24T10:02:00Z",
      updatedAt: "2026-09-24T10:02:00Z",
      url: `${GITHUB_REPOSITORY.url}/pull/214#issuecomment-1`,
    },
  ],
  reviewComments: [
    {
      author: "sam-dev",
      state: "APPROVED",
      body: "Tested on a throttled connection; resuming works.",
      bodyHtml: "<p>Tested on a throttled connection; resuming works.</p>",
      submittedAt: "2026-09-24T11:40:00Z",
    },
  ],
  commitSummaries: [
    pullCommit("9c1e4a7", "Add ResumableUpload", "2026-09-23T09:05:00Z"),
    pullCommit("3f8b2d0", "Upload photos in chunks from UploadButton", "2026-09-23T09:10:00Z"),
    pullCommit("e51a9c3", "Keep single-request uploads for small files", "2026-09-24T08:52:00Z"),
  ],
};

function pullCommit(shortSha, subject, committedAt) {
  return {
    sha: `${shortSha}${"0".repeat(33)}`,
    shortSha,
    subject,
    authorName: "Mira K.",
    committedAt,
    url: `${GITHUB_REPOSITORY.url}/commit/${shortSha}`,
  };
}

const NOTES_TREE = {
  "": {
    directories: [
      { id: "dir-lumen", name: "Lumen", updatedAtMs: MANUAL_NOW - 3 * 60_000, directoryCount: 1, noteCount: 1 },
      { id: "dir-launch", name: "Launch", updatedAtMs: MANUAL_NOW - 26 * 60 * 60_000, directoryCount: 0, noteCount: 1 },
    ],
    notes: [{ id: "note-inbox", name: "Inbox", updatedAtMs: MANUAL_NOW - 2 * 60 * 60_000 }],
  },
  "dir-lumen": {
    directories: [
      { id: "dir-decisions", name: "Decisions", updatedAtMs: MANUAL_NOW - 3 * 60_000, directoryCount: 0, noteCount: 2 },
    ],
    notes: [{ id: "note-release-checklist", name: "Release checklist", updatedAtMs: MANUAL_NOW - 3 * 24 * 60 * 60_000 }],
  },
  "dir-decisions": {
    directories: [],
    notes: [
      { id: "note-resumable-uploads", name: "Resumable uploads", updatedAtMs: MANUAL_NOW - 41 * 60_000 },
      { id: MANUAL_NOTE_ID, name: "Theme tokens", updatedAtMs: MANUAL_NOW - 3 * 60_000 },
    ],
  },
  "dir-launch": {
    directories: [],
    notes: [{ id: "note-announcement", name: "Announcement outline", updatedAtMs: MANUAL_NOW - 26 * 60 * 60_000 }],
  },
};

const NOTES = {
  "note-announcement": {
    id: "note-announcement",
    name: "Announcement outline",
    content: "# Announcement outline\n\nIntroduce Lumen's dark theme:\n\n- Show Settings in light and dark themes.\n- Explain that System follows the device's appearance.\n- Mention that the theme choice is remembered per browser.\n",
    location: [{ id: "dir-launch", name: "Launch" }],
    createdAtMs: MANUAL_NOW - 27 * 60 * 60_000,
    updatedAtMs: MANUAL_NOW - 26 * 60 * 60_000,
    createdBy: { threadId: MANUAL_TASKS.announcement.threadId, state: "active", displayName: MANUAL_TASKS.announcement.title },
    updatedBy: { threadId: MANUAL_TASKS.announcement.threadId, state: "active", displayName: MANUAL_TASKS.announcement.title },
  },
  "note-release-checklist": {
    id: "note-release-checklist",
    name: "Release checklist",
    content: "# Release checklist\n\nBefore shipping a Lumen release:\n\n- Run the browser tests in light and dark themes.\n- Check the small-screen navigation.\n- Review the theme tokens against the final UI.\n- Publish the release notes.\n",
    location: [{ id: "dir-lumen", name: "Lumen" }],
    createdAtMs: MANUAL_NOW - 4 * 24 * 60 * 60_000,
    updatedAtMs: MANUAL_NOW - 3 * 24 * 60 * 60_000,
    createdBy: { threadId: MANUAL_TASKS.darkTheme.threadId, state: "active", displayName: MANUAL_TASKS.darkTheme.title },
    updatedBy: { threadId: MANUAL_TASKS.darkTheme.threadId, state: "active", displayName: MANUAL_TASKS.darkTheme.title },
  },
  [MANUAL_NOTE_ID]: {
    id: MANUAL_NOTE_ID,
    name: "Theme tokens",
    content: [
      "# Theme tokens",
      "",
      "Every color comes from a CSS variable in `src/styles/theme.css`. Components never use a literal color.",
      "",
      "| Token | Light | Dark |",
      "| --- | --- | --- |",
      "| `--surface` | `#ffffff` | `#141414` |",
      "| `--text` | `#1d1d1f` | `#ededed` |",
      "| `--accent` | `#0a7c59` | `#6fd3ae` |",
      "",
      "## Decisions",
      "",
      "- **System** is the default, and a choice is remembered per browser.",
      "- New components add a token here before using a new color.",
      "",
    ].join("\n"),
    location: [
      { id: "dir-lumen", name: "Lumen" },
      { id: "dir-decisions", name: "Decisions" },
    ],
    createdAtMs: MANUAL_NOW - 3 * 24 * 60 * 60_000,
    updatedAtMs: MANUAL_NOW - 3 * 60_000,
    createdBy: { threadId: MANUAL_TASKS.pagination.threadId, state: "active", displayName: MANUAL_TASKS.pagination.title },
    updatedBy: { threadId: MANUAL_TASKS.darkTheme.threadId, state: "active", displayName: MANUAL_TASKS.darkTheme.title },
  },
};

export async function installManualAntigravity(page) {
  await page.route("**/api/antigravity/{status,refresh}",route=>route.fulfill({json:{
    runtime:{restarting:false,running:true,pid:4301,version:"0.7.2",sessions:2,idleTimeoutSecs:600,error:null},
    installation:{ready:true,version:"1.5.23",minimumVersion:"1.5.23",installed:true,executable:"/Users/alex/.local/bin/agy",error:null},
    auth:{verified:{authenticated:true,tier:{id:"g1-pro-tier",name:"Google AI Pro"},verifiedAtMs:MANUAL_NOW}},
    usage:{windows:[
      {group:"Gemini",period:"weekly",percent:9,resetsAt:"2026-11-07T08:50:00Z"},
      {group:"Gemini",period:"fiveHours",percent:3,resetsAt:"2026-11-01T08:24:00Z"},
      {group:"Claude / GPT",period:"weekly",percent:0,resetsAt:"2026-11-08T05:30:00Z"},
      {group:"Claude / GPT",period:"fiveHours",percent:0,resetsAt:"2026-11-01T10:30:00Z"},
      {group:"Gemini 4 Argon",period:"weekly",percent:1,resetsAt:"2026-11-07T03:18:00Z"},
    ],error:null},refreshing:false,modelsAvailable:true,modelsError:null,
  }}));
}
