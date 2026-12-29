import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { displayLanguages } from "./localization.js";

const source = readFileSync(
  new URL("./service-worker.js", import.meta.url),
  "utf8",
).replace(
  '"caffold-shell-__CAFFOLD_BUILD_ID__"',
  '"caffold-shell-test-build"',
);

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createHarness(options = {}) {
  const listeners = new Map();
  const deletedCaches = [];
  const openedCaches = [];
  const skipWaitingCalls = [];
  const claimCalls = [];
  const notifications = [];
  const openedWindows = [];
  const puts = [];

  const cacheEntries = options.cacheEntries ?? {
    "caffold-shell-test-build": new Map(),
  };
  const openCache = (key) => {
    cacheEntries[key] ??= new Map();
    const entries = cacheEntries[key];
    return {
      match: options.match ?? (async (path) => entries.get(path)),
      async put(path, response) {
        puts.push({ cache: key, path, response });
        await options.onPut?.();
        entries.set(path, response);
      },
    };
  };

  const controlledClients = options.controlledClients ?? [];
  const allClients = options.allClients ?? controlledClients;
  const context = {
    AbortSignal: options.AbortSignal ?? AbortSignal,
    Promise,
    performance: options.performance ?? performance,
    Response,
    setTimeout,
    clearTimeout,
    Set,
    URL,
    caches: {
      delete: async (key) => {
        deletedCaches.push(key);
        return true;
      },
      keys: async () => options.cacheKeys ?? Object.keys(cacheEntries),
      match: options.matchStorage ?? (async (path, { cacheName }) => cacheEntries[cacheName]?.get(path)),
      open: async (key) => {
        openedCaches.push(key);
        return openCache(key);
      },
    },
    fetch: options.fetch ?? (async () => new Response("network")),
    self: {
      addEventListener(type, listener) {
        listeners.set(type, listener);
      },
      clients: {
        claim() {
          claimCalls.push(true);
        },

        async matchAll(matchOptions = {}) {
          return matchOptions.includeUncontrolled ? allClients : controlledClients;
        },

        async openWindow(route) {
          openedWindows.push(route);
          return options.openWindowResult;
        },
      },
      location: { origin: "https://caffold.test" },
      navigator: { languages: options.languages ?? ["en-US"] },
      registration: {
        async showNotification(title, notificationOptions) {
          notifications.push([title, notificationOptions]);
        },
      },
      async skipWaiting() {
        skipWaitingCalls.push(true);
      },
    },
  };
  const workerLanguages = vm.runInNewContext(source + "\nObject.keys(WORKER_COPY)", context);

  return {
    workerLanguages,
    claimCalls,
    deletedCaches,
    openedCaches,
    openedWindows,
    notifications,
    puts,
    skipWaitingCalls,

    async dispatchExtendable(type, properties = {}) {
      let completion = Promise.resolve();
      listeners.get(type)({
        ...properties,
        waitUntil(value) {
          completion = Promise.resolve(value);
        },
      });
      await completion;
    },

    dispatchFetch(request, resultingClientId = "") {
      let response;
      listeners.get("fetch")({
        request,
        resultingClientId,
        respondWith(value) {
          response = Promise.resolve(value);
        },
      });
      return response;
    },
  };
}

test("an upgrade before registration caches only the entry and logo, then fills the registered shell", async () => {
  const fetched = [];
  let registered = false;

  const harness = createHarness({
    fetch: async (path, init) => {
      fetched.push(path);

      if (path === "/api/auth/session") {
        assert.equal(init.method, "HEAD");
        assert.equal(init.cache, "no-store");
        return new Response(null, { status: registered ? 200 : 401 });
      }

      if (path === "/") assert.equal(init.credentials, "omit");
      return new Response(path);
    },
  });

  await harness.dispatchExtendable("install");
  assert.deepEqual(fetched, ["/api/auth/session", "/", "/assets/icons/caffold.png"]);
  assert.deepEqual(
    harness.puts.map((item) => item.path),
    fetched.slice(1),
  );

  registered = true;
  await harness.dispatchExtendable("message", { data: { type: "caffold:startup-ready" } });
  assert.ok(harness.puts.some((item) => item.path === "/assets/app.js"));
  assert.ok(harness.puts.every((item) => !item.path.startsWith("/api/")));
});

test("registration notices open device settings and omit device details", async () => {
  const harness = createHarness();
  const json = () => ({ kind: "deviceRegistered", displayLocale: "en", tag: "a".repeat(32) });

  await harness.dispatchExtendable("push", { data: { json } });

  const [notice] = harness.notifications;
  assert.equal(notice[0], "Caffold");
  assert.equal(notice[1].data.route, "/settings/devices");
});

test("installs the complete shell without replacing the current worker", async () => {
  const gate = deferred();
  const fetched = [];
  const harness = createHarness({
    fetch: async (path) => {
      fetched.push(path);
      await gate.promise;
      return new Response(`network ${path}`);
    },
  });

  const completion = harness.dispatchExtendable("install");
  await Promise.resolve();
  assert.equal(harness.skipWaitingCalls.length, 0);
  gate.resolve();
  await completion;

  assert.equal(harness.skipWaitingCalls.length, 0);
  const installedAssets = harness.puts.map(({ path }) => path);
  assert.deepEqual(
    [...installedAssets].sort(),
    fetched.filter((path) => path !== "/api/auth/session").sort(),
  );
  assert.ok(
    harness.puts.every(({ cache }) => cache === "caffold-shell-test-build"),
  );
  assert.ok(installedAssets.includes("/assets/file-status.js"));
  assert.ok(installedAssets.includes("/"));
  assert.ok(!installedAssets.includes("/assets/manifest.webmanifest"));
  assert.ok(installedAssets.includes("/assets/pages/foreground-recovery.js"));
  assert.ok(
    installedAssets.includes(
      "/assets/pages/foreground-recovery/browser-signals.js",
    ),
  );
  assert.ok(
    installedAssets.includes(
      "/assets/pages/foreground-recovery/lifecycle.js",
    ),
  );
  assert.ok(
    installedAssets.includes(
      "/assets/pages/foreground-recovery/machine.js",
    ),
  );
  assert.ok(installedAssets.includes("/assets/pages/pwa-update-lifecycle.js"));
  assert.ok(
    installedAssets.includes("/assets/pages/pwa-update-lifecycle/machine.js"),
  );
  assert.ok(
    installedAssets.includes("/assets/pages/pwa-update-lifecycle/runtime.js"),
  );
  assert.ok(installedAssets.includes("/assets/pages/components/update-dialog.js"));
  assert.ok(
    installedAssets.includes(
      "/assets/pages/(task-workspace)/codex-status/components/runtime-restart-dialog.js",
    ),
  );
  assert.ok(
    installedAssets.includes(
      "/assets/pages/(task-workspace)/codex-status/components/runtime-update-dialog.js",
    ),
  );
});

function taggedResponse(body, tag) {
  return new Response(body, { headers: { ETag: tag } });
}

function installedResponse(harness, path) {
  return harness.puts.find(
    (put) => put.cache === "caffold-shell-test-build" && put.path === path,
  )?.response;
}

test("copies a file the server calls unchanged from an earlier build's cache", async () => {
  const requests = [];
  const harness = createHarness({
    cacheEntries: {
      "caffold-shell-older-build": new Map([
        ["/assets/app.js", taggedResponse("older app", '"app-older"')],
      ]),
      "caffold-shell-current-build": new Map([
        ["/assets/app.js", taggedResponse("current app", '"app-current"')],
      ]),
      "caffold-shell-test-build": new Map(),
    },
    fetch: async (path, init) => {
      requests.push({ path, init });
      return path === "/assets/app.js"
        ? new Response(null, { status: 304 })
        : new Response(`network ${path}`);
    },
  });

  await harness.dispatchExtendable("install");

  assert.equal(await installedResponse(harness, "/assets/app.js").text(), "current app");
  // The worker builds the request options in its own context.
  assert.deepEqual(
    JSON.parse(JSON.stringify(requests.filter(({ path }) => path === "/assets/app.js"))),
    [{
      path: "/assets/app.js",
      init: { cache: "no-store", headers: { "If-None-Match": '"app-current"' } },
    }],
  );
  assert.equal(
    await installedResponse(harness, "/assets/styles.css").text(),
    "network /assets/styles.css",
  );
});

test("downloads a file the server says changed since the earlier build", async () => {
  const harness = createHarness({
    cacheEntries: {
      "caffold-shell-current-build": new Map([
        ["/assets/app.js", taggedResponse("current app", '"app-current"')],
      ]),
      "caffold-shell-test-build": new Map(),
    },
    fetch: async (path) =>
      new Response(path === "/assets/app.js" ? "replacement app" : `network ${path}`),
  });

  await harness.dispatchExtendable("install");

  assert.equal(
    await installedResponse(harness, "/assets/app.js").text(),
    "replacement app",
  );
});

test("downloads a file without asking when no earlier copy carries a tag", async () => {
  const requests = [];
  const harness = createHarness({
    cacheEntries: {
      "caffold-shell-current-build": new Map([["/", new Response("current shell")]]),
      "other-cache": new Map([
        ["/assets/app.js", taggedResponse("other app", '"app-other"')],
      ]),
      "caffold-shell-test-build": new Map([
        ["/assets/styles.css", taggedResponse("partial styles", '"styles-partial"')],
      ]),
    },
    fetch: async (path, init) => {
      requests.push({ path, init });
      return new Response(`network ${path}`);
    },
  });

  await harness.dispatchExtendable("install");

  // Even an authenticated install must cache the public entry without a cookie.
  const entries = requests.filter((request) => request.path === "/");
  assert.equal(entries.length, 1);
  assert.deepEqual({ ...entries[0].init }, { credentials: "omit", cache: "no-store" });
  assert.equal(await installedResponse(harness, "/").text(), "network /");

  for (const path of ["/assets/app.js", "/assets/styles.css"]) {
    assert.deepEqual(requests.filter((request) => request.path === path), [
      { path, init: undefined },
    ]);
    assert.equal(await installedResponse(harness, path).text(), `network ${path}`);
  }
});

test("discards the build's cache when any shell file cannot be fetched", async () => {
  const harness = createHarness({
    cacheEntries: {
      "caffold-shell-current-build": new Map([
        ["/assets/app.js", taggedResponse("current app", '"app-current"')],
      ]),
      "caffold-shell-test-build": new Map(),
    },
    fetch: async (path) => {
      if (path === "/assets/styles.css") {
        return new Response("unavailable", { status: 503 });
      }
      return path === "/assets/app.js"
        ? new Response(null, { status: 304 })
        : new Response(`network ${path}`);
    },
  });

  await assert.rejects(harness.dispatchExtendable("install"), /\/assets\/styles\.css: 503/);
  assert.deepEqual(harness.deletedCaches, ["caffold-shell-test-build"]);
});

for (const [name, url, cachePath] of [
  ["navigation", "https://caffold.test/tasks/83?tab=1", "/"],
  ["asset", "https://caffold.test/assets/app.js?v=1", "/assets/app.js"],
]) {
  test(`serves cached ${name} by exact path without waiting for a stalled network`, async () => {
    const lookups = [];
    let fetchCalls = 0;
    const harness = createHarness({
      fetch: () => {
        fetchCalls += 1;
        return new Promise(() => {});
      },
      match: async (path, { ignoreSearch = false } = {}) => {
        lookups.push({ path, ignoreSearch });
        return new Response(`cached ${name}`);
      },
    });

    const response = await harness.dispatchFetch({ method: "GET", url });
    assert.equal(await response.text(), `cached ${name}`);
    assert.deepEqual(lookups, [{ path: cachePath, ignoreSearch: false }]);
    assert.equal(fetchCalls, 0);
    assert.deepEqual(harness.openedCaches, ["caffold-shell-test-build"]);
  });

  test(`forwards the original ${name} query when only an older build has the file`, async () => {
    const harness = createHarness({
      cacheEntries: {
        "caffold-shell-older": new Map([[cachePath, new Response("older")]]),
      },
      fetch: async (request) => new Response(request.url),
    });

    const response = await harness.dispatchFetch({ method: "GET", url });
    assert.equal(await response.text(), url);
    assert.deepEqual(harness.openedCaches, ["caffold-shell-test-build"]);
  });
}

test("fails a missing shell request explicitly after the network bound", async () => {
  let timeoutDelay;
  const deadline = new AbortController();
  const harness = createHarness({
    AbortSignal: {
      timeout(delay) {
        timeoutDelay = delay;
        queueMicrotask(() => deadline.abort());
        return deadline.signal;
      },
    },
    fetch: (_request, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });

  const response = await harness.dispatchFetch({
    method: "GET",
    url: "https://caffold.test/assets/app.js",
  });
  assert.equal(response.status, 504);
  assert.equal(response.headers.get("Content-Language"), "en");
  assert.equal(await response.text(), "Caffold app shell is unavailable.");
  assert.equal(timeoutDelay, 3000);
});

test("keeps the shell network deadline active while the response body is pending", async () => {
  const deadline = new AbortController();
  const chunk = new TextEncoder().encode("/* partial shell */");
  const harness = createHarness({
    AbortSignal: { timeout: () => deadline.signal },
    fetch: async (_request, { signal }) => new Response(new ReadableStream({
      start(body) {
        body.enqueue(chunk);
        signal.addEventListener("abort", () => body.error(signal.reason));
      },
    })),
  });

  const response = await harness.dispatchFetch({
    method: "GET",
    url: "https://caffold.test/assets/styles.css",
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  assert.deepEqual(await reader.read(), { value: chunk, done: false });

  deadline.abort(new DOMException("Shell response timed out", "TimeoutError"));
  await assert.rejects(reader.read(), { name: "TimeoutError" });
});

test("a missing offline app page uses the last confirmed host language ahead of the browser's", async () => {
  const harness = createHarness({
    cacheEntries: {
      "caffold-host-display-language": new Map([
        ["/.caffold/display-language", new Response("ko")],
      ]),
    },
    languages: ["en-US"],
    fetch: async () => { throw new Error("offline"); },
  });

  const response = await harness.dispatchFetch({ method: "GET", url: "https://caffold.test/notes" });
  assert.equal(response.status, 504);
  assert.equal(response.headers.get("Content-Language"), "ko");
  assert.equal(await response.text(), "Caffold 앱을 불러올 수 없습니다.");
});

test("an unreadable shell cache can still load the page from the network", async () => {
  const harness = createHarness({
    match: async () => { throw new Error("storage unavailable"); },
    fetch: async () => new Response("fresh shell"),
  });

  const response = await harness.dispatchFetch({ method: "GET", url: "https://caffold.test/notes" });
  assert.equal(await response.text(), "fresh shell");
});

test("an offline browser without a known host language uses its first supported preference", async () => {
  const harness = createHarness({
    cacheEntries: {
      "caffold-host-display-language": new Map([
        ["/.caffold/display-language", new Response("unknown")],
      ]),
    },
    languages: ["nl", "ja-JP", "ko-KR", "en-US"],
    fetch: async () => { throw new Error("offline"); },
  });

  const response = await harness.dispatchFetch({ method: "GET", url: "https://caffold.test/tasks" });
  assert.equal(response.headers.get("Content-Language"), "ja");
  assert.equal(await response.text(), "Caffold アプリを読み込めません。");
});

test("unavailable storage and unsupported browser languages leave the offline response in English", async () => {
  const harness = createHarness({
    matchStorage: async () => { throw new Error("storage unavailable"); },
    languages: ["nl", "pl-PL"],
    fetch: async () => { throw new Error("offline"); },
  });

  const response = await harness.dispatchFetch({ method: "GET", url: "https://caffold.test/settings" });
  assert.equal(response.headers.get("Content-Language"), "en");
  assert.equal(await response.text(), "Caffold app shell is unavailable.");
});

test("offline navigation keeps the host's Simplified Chinese over a Traditional Chinese browser", async () => {
  const harness = createHarness({
    cacheEntries: {
      "caffold-host-display-language": new Map([
        ["/.caffold/display-language", new Response("zh-Hans")],
      ]),
    },
    languages: ["zh-TW"],
    fetch: async () => { throw new Error("offline"); },
  });

  const response = await harness.dispatchFetch({ method: "GET", url: "https://caffold.test/settings" });
  assert.equal(response.headers.get("Content-Language"), "zh-Hans");
  assert.equal(await response.text(), "无法加载 Caffold。");
});

test("an offline browser in Hong Kong uses Traditional Chinese while the host language is unknown", async () => {
  const harness = createHarness({
    languages: ["nl", "zh-HK", "en-US"],
    fetch: async () => { throw new Error("offline"); },
  });

  const response = await harness.dispatchFetch({ method: "GET", url: "https://caffold.test/settings" });
  assert.equal(response.headers.get("Content-Language"), "zh-Hant");
  assert.equal(await response.text(), "無法載入 Caffold。");
});

test("an offline Russian browser uses Russian while the host language is unknown", async () => {
  const harness = createHarness({
    languages: ["nl", "ru-RU", "en-US"],
    fetch: async () => { throw new Error("offline"); },
  });

  const response = await harness.dispatchFetch({ method: "GET", url: "https://caffold.test/settings" });
  assert.equal(response.headers.get("Content-Language"), "ru");
  assert.equal(await response.text(), "Не удалось загрузить Caffold.");
});

test("keeps API and unknown asset requests network-only", () => {
  const harness = createHarness();
  assert.equal(
    harness.dispatchFetch({ method: "GET", url: "https://caffold.test/api/health" }),
    undefined,
  );
  assert.equal(
    harness.dispatchFetch({
      method: "GET",
      url: "https://caffold.test/assets/not-in-this-build.js",
    }),
    undefined,
  );
});

test("retains old shell caches while an older client is still open", async () => {
  const messages = [];
  const harness = createHarness({
    allClients: [{
      id: "old-client",
      postMessage(message) {
        messages.push(message);
      },
    }],
    cacheKeys: ["caffold-shell-old-build", "caffold-shell-test-build"],
    controlledClients: [],
  });

  await harness.dispatchExtendable("activate");
  assert.deepEqual(harness.deletedCaches, []);
  assert.deepEqual(harness.claimCalls, []);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, "caffold:update-ready");
  assert.equal(messages[0].buildId, "test-build");
});

test("reports the active build ID to a requesting client", async () => {
  const messages = [];
  const harness = createHarness();
  await harness.dispatchExtendable("message", {
    data: { type: "caffold:get-build-id" },
    source: {
      postMessage(message) {
        messages.push(message);
      },
    },
  });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, "caffold:update-ready");
  assert.equal(messages[0].buildId, "test-build");
});

test("reports the number of startup scripts on the requesting port", async () => {
  const replies = [];
  const harness = createHarness();
  const scripts = [...source.matchAll(/^\s+"\/assets\/[^"\n]+\.m?js",$/gm)];
  await harness.dispatchExtendable("message", {
    data: { type: "caffold:get-startup-module-count" },
    ports: [{ postMessage: (count) => replies.push(count) }],
  });

  // Voice Input and Voice Chat each load one worklet after startup.
  assert.deepEqual(replies, [scripts.length - 2]);
  assert.deepEqual(harness.openedCaches, []);
});

test("activates a prepared build only after explicit user intent", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("message", {
    data: { type: "caffold:activate-prepared-build" },
  });
  assert.equal(harness.skipWaitingCalls.length, 1);
  assert.equal(harness.claimCalls.length, 0);
});

test("acknowledges invoking skipWaiting to the requesting page", async () => {
  const harness = createHarness();
  const replies = [];
  await harness.dispatchExtendable("message", {
    data: { type: "caffold:activate-prepared-build", attempt: 2 },
    source: { postMessage(reply) {
      assert.equal(harness.skipWaitingCalls.length, 1);
      replies.push(reply);
    } },
  });
  assert.equal(replies.length, 1);
  assert.equal(replies[0].type, "caffold:skip-waiting-called");
  assert.equal(replies[0].attempt, 2);
  assert.ok(Number.isSafeInteger(replies[0].calledAt));
});

test("reports pending shell lookups with elapsed time and forgets completed work", async () => {
  let now = 100;
  const lookup = deferred();
  const entered = deferred();
  const harness = createHarness({
    performance: { now: () => now },
    match: () => { entered.resolve(); return lookup.promise; },
  });

  const fetch = harness.dispatchFetch({ method: "GET", url: "https://caffold.test/tasks/private-id?query=private" });
  await entered.promise;
  now = 5600;
  const replies = [];
  const query = {
    data: { type: "caffold:get-update-work" },
    ports: [{ postMessage: reply => replies.push(reply) }],
  };
  await harness.dispatchExtendable("message", query);
  assert.equal(replies[0].buildId, "test-build");
  assert.equal(replies[0].work, "cache.match / (5500 ms)");

  lookup.resolve(new Response("shell"));
  assert.equal(await (await fetch).text(), "shell");
  await harness.dispatchExtendable("message", query);
  assert.equal(replies[1].work, "none observed");
});

test("claims clients only after an explicit prepared-build transition", async () => {
  const messages = [];
  const harness = createHarness();
  await harness.dispatchExtendable("message", {
    data: { type: "caffold:claim-prepared-build" },
    source: {
      postMessage(message) {
        messages.push(message);
      },
    },
  });
  assert.equal(harness.claimCalls.length, 1);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, "caffold:update-controlled");
  assert.equal(messages[0].buildId, "test-build");
});

test("removes only stale shell caches after all clients transition", async () => {
  const client = { id: "current-client" };
  const harness = createHarness({
    allClients: [client],
    cacheKeys: [
      "caffold-shell-old-build",
      "caffold-shell-test-build",
      "unrelated-cache",
    ],
    controlledClients: [client],
  });

  await harness.dispatchExtendable("message", {
    data: {
      type: "caffold:prune-shell-caches",
      cacheNames: [
        "caffold-shell-old-build",
        "caffold-shell-test-build",
        "unrelated-cache",
      ],
    },
  });
  assert.deepEqual(harness.deletedCaches, ["caffold-shell-old-build"]);
  assert.deepEqual(harness.claimCalls, []);
});

test("shows status-only terminal notifications even while clients are open", async () => {
  const harness = createHarness({
    controlledClients: [{ url: "https://caffold.test/tasks/thread-1" }],
  });
  await harness.dispatchExtendable("push", {
    data: {
      json: () => ({
        taskId: "thread-1",
        turnId: "turn-1",
        status: "completed",
        taskName: "Review Web Push",
        tag: "topic_123",
      }),
    },
  });

  assert.equal(harness.notifications.length, 1);
  const [title, options] = harness.notifications[0];
  assert.equal(title, "Review Web Push");
  assert.equal(options.body, "Completed");
  assert.equal(options.tag, "topic_123");
  assert.equal(options.renotify, true);
  assert.deepEqual({ ...options.data }, {
    route: "/tasks/thread-1",
  });
  // No page draws a notification, so the server picks the icon it shows now.
  assert.equal(options.icon, "/icons/current/icon-192.png");
  assert.equal(options.badge, "/assets/icons/favicon-32.png");
});

test("a completed Bot turn opens its Bot address from the notification", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    botId: "coordinator", turnId: "turn-1",
    status: "completed", tag: "topic_123",
  }) } });
  const [, options] = harness.notifications[0];
  assert.equal(options.data.route, "/bots/coordinator");

  await harness.dispatchExtendable("notificationclick", {
    notification: { data: options.data, close() {} },
  });
  assert.deepEqual(harness.openedWindows, ["/bots/coordinator"]);
});

for (const [target, route] of [
  [{ taskId: "worker" }, "/tasks/worker"],
  [{ botId: "coordinator" }, "/bots/coordinator"],
]) {
  test(`an agent message opens its calling conversation at ${route}`, async () => {
    const harness = createHarness();
    await harness.dispatchExtendable("push", { data: { json: () => ({
      kind: "agentMessage", ...target, taskName: "Release", tag: "topic_123",
      message: "The build is ready.", route: "/tasks/someone-else",
    }) } });
    const [[title, options]] = harness.notifications;
    assert.equal(title, "Release");
    assert.equal(options.body, "The build is ready.");
    assert.equal(options.data.route, route);

    await harness.dispatchExtendable("notificationclick", {
      notification: { data: options.data, close() {} },
    });
    assert.deepEqual(harness.openedWindows, [route]);
  });
}

test("drops agent messages with missing text or ambiguous destinations", async () => {
  const harness = createHarness();
  for (const fields of [
    { message: " " },
    { message: 1 },
    { message: "Ready", botId: "coordinator" },
    { message: "Ready", taskId: "../settings" },
  ]) {
    await harness.dispatchExtendable("push", { data: { json: () => ({
      kind: "agentMessage", taskId: "worker", tag: "topic_123", ...fields,
    }) } });
  }
  assert.deepEqual(harness.notifications, []);
});

test("uses the host language for a terminal turn with no open windows", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "ko", taskId: "thread-1", turnId: "turn-1", status: "failed",
    taskName: "Original title", tag: "topic_123",
  }) } });
  const [title, options] = harness.notifications[0];
  assert.equal(title, "Original title");
  assert.equal(options.body, "실패");
  assert.equal(options.data.route, "/tasks/thread-1");
});

test("uses a completed turn's original answer as the body", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "ko", taskId: "thread-1", turnId: "turn-1", status: "completed",
    taskName: "Task", answerPreview: "The checks passed.", tag: "topic_123",
  }) } });

  const [[title, options]] = harness.notifications;
  assert.equal(title, "Task");
  assert.equal(options.body, "The checks passed.");
  assert.equal(options.data.route, "/tasks/thread-1");
});

test("keeps a completed body of exactly 100 visible characters", async () => {
  const harness = createHarness();
  const answer = "가".repeat(100);
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "ko", taskId: "thread-1", turnId: "turn-1", status: "completed",
    taskName: "Task", answerPreview: answer, tag: "topic_123",
  }) } });

  assert.equal(harness.notifications[0][1].body, answer);
});

test("favors a nearby word end in a preview whose Task has no name", async () => {
  const harness = createHarness();
  const firstWords = "The review found two follow-up items and two old paths. All other changes are ready for review.";
  await harness.dispatchExtendable("push", { data: { json: () => ({
    taskId: "thread-1", turnId: "turn-1", status: "completed",
    answerPreview: `${firstWords} Details are in the conversation.`, tag: "topic_123",
  }) } });

  const [[title, options]] = harness.notifications;
  assert.equal(title, "Caffold");
  assert.equal(options.body, `${firstWords}…`);
});

test("respects a nearby word boundary without spaces in a Japanese answer", async () => {
  const harness = createHarness();
  const beginning = "あ".repeat(92) + "明日の予定を";
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "ja", taskId: "thread-1", turnId: "turn-1", status: "completed",
    taskName: "Task", answerPreview: beginning + "確認します。", tag: "topic_123",
  }) } });

  assert.equal(harness.notifications[0][1].body, `${beginning}…`);
});

test("cuts an unbroken answer at a grapheme boundary", async () => {
  const harness = createHarness();
  const emoji = "👩‍💻";
  const syllable = "한";
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "ko", taskId: "thread-1", turnId: "turn-1", status: "completed",
    taskName: "Task", answerPreview: (emoji + syllable).repeat(50) + "…", tag: "topic_123",
  }) } });

  assert.equal(harness.notifications[0][1].body, `${(emoji + syllable).repeat(49)}${emoji}…`);
});

test("keeps the completion status when its answer preview is empty", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    taskId: "thread-1", turnId: "turn-1", status: "completed",
    taskName: "Task", answerPreview: " \t ", tag: "topic_123",
  }) } });

  assert.equal(harness.notifications[0][1].body, "Completed");
});

test("shows only the failure status even if the payload has an answer", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    taskId: "thread-1", turnId: "turn-1", status: "failed",
    taskName: "Task", answerPreview: "An answer", tag: "topic_123",
  }) } });

  assert.equal(harness.notifications[0][1].body, "Failed");
});

test("shows only the interrupted status even if the payload has an answer", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    taskId: "thread-1", turnId: "turn-1", status: "interrupted",
    taskName: "Task", answerPreview: "An answer", tag: "topic_123",
  }) } });

  assert.equal(harness.notifications[0][1].body, "Interrupted");
});

test("isolates an inserted answer in an Arabic completion notice", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "ar", taskId: "thread-1", turnId: "turn-1", status: "completed",
    taskName: "Task", answerPreview: "Tests passed.", tag: "topic_123",
  }) } });

  const [[, options]] = harness.notifications;
  assert.equal(options.body, "\u2068Tests passed.\u2069");
  assert.equal(options.dir, "rtl");
});

test("the classic worker has copy for every supported app language", () => {
  const { workerLanguages } = createHarness();
  assert.deepEqual(Array.from(workerLanguages).sort(), Object.keys(displayLanguages).sort());
});

test("keeps a mixed-direction task title readable in an Arabic notification", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "ar", kind: "actionRequired", taskId: "thread-1",
    taskName: "Review src/main.ts:147", tag: "topic_123",
  }) } });
  const [title, options] = harness.notifications[0];
  assert.equal(title, "\u2068Review src/main.ts:147\u2069");
  assert.equal(options.body, "الموافقة مطلوبة");
  assert.equal(options.lang, "ar");
  assert.equal(options.dir, "rtl");
  assert.equal(options.data.route, "/tasks/thread-1");
});

test("shows a Korean approval notification when the task has no name", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "ko", kind: "actionRequired", taskId: "thread-1", taskName: null, tag: "topic_123",
  }) } });
  const [title, options] = harness.notifications[0];
  assert.equal(title, "Caffold");
  assert.equal(options.body, "승인 필요");
});

test("shows an approval notification in Japanese without a window", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "ja", kind: "actionRequired", taskId: "thread-1", taskName: "Original title", tag: "topic_123",
  }) } });
  const [title, options] = harness.notifications[0];
  assert.equal(title, "Original title");
  assert.equal(options.body, "承認が必要です");
  assert.equal(options.data.route, "/tasks/thread-1");
});

test("shows an approval notification in Spanish without a window", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "es", kind: "actionRequired", taskId: "thread-1", taskName: "Original title", tag: "topic_123",
  }) } });
  const [title, options] = harness.notifications[0];
  assert.equal(title, "Original title");
  assert.equal(options.body, "Se requiere aprobación");
  assert.equal(options.data.route, "/tasks/thread-1");
});

test("shows an approval notification in Simplified Chinese without a window", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "zh-Hans", kind: "actionRequired", taskId: "thread-1", taskName: "Original title", tag: "topic_123",
  }) } });
  const [title, options] = harness.notifications[0];
  assert.equal(title, "Original title");
  assert.equal(options.body, "需要审批");
  assert.equal(options.data.route, "/tasks/thread-1");
});

test("shows an approval notification in Traditional Chinese without a window", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", { data: { json: () => ({
    displayLocale: "zh-Hant", kind: "actionRequired", taskId: "thread-1", taskName: "Original title", tag: "topic_123",
  }) } });
  const [title, options] = harness.notifications[0];
  assert.equal(title, "Original title");
  assert.equal(options.body, "需要核准");
  assert.equal(options.data.route, "/tasks/thread-1");
});

for (const [displayLocale, body] of [
  ["pt", "Aprovação necessária"],
  ["fr", "Approbation requise"],
  ["de", "Genehmigung erforderlich"],
  ["it", "Approvazione richiesta"],
  ["ru", "Требуется разрешение"],
]) {
  test(`shows an approval notification in ${displayLocale} without a window`, async () => {
    const harness = createHarness();
    await harness.dispatchExtendable("push", { data: { json: () => ({
      displayLocale, kind: "actionRequired", taskId: "thread-1", taskName: "Original title", tag: "topic_123",
    }) } });
    const [title, options] = harness.notifications[0];
    assert.equal(title, "Original title");
    assert.equal(options.body, body);
    assert.equal(options.data.route, "/tasks/thread-1");
  });
}

test("falls back to Caffold and status-only copy when the task name is unavailable", async () => {
  const harness = createHarness();
  await harness.dispatchExtendable("push", {
    data: {
      json: () => ({
        taskId: "thread-1",
        turnId: "turn-1",
        status: "failed",
        taskName: null,
        tag: "topic_123",
      }),
    },
  });

  assert.equal(harness.notifications.length, 1);
  const [title, options] = harness.notifications[0];
  assert.equal(title, "Caffold");
  assert.equal(options.body, "Task failed");
  assert.equal(options.renotify, true);
});

test("shows a waiting task under its own name and generic copy", async () => {
  const harness = createHarness({
    controlledClients: [{ url: "https://caffold.test/tasks/thread-1" }],
  });
  await harness.dispatchExtendable("push", {
    data: {
      json: () => ({
        kind: "actionRequired",
        taskId: "thread-1",
        taskName: "Review Web Push",
        tag: "topic_456",
      }),
    },
  });
  await harness.dispatchExtendable("push", {
    data: {
      json: () => ({
        kind: "actionRequired",
        taskId: "thread-2",
        taskName: null,
        tag: "topic_789",
      }),
    },
  });

  assert.deepEqual(harness.notifications.map(([title, options]) => [
    title,
    options.body,
    options.tag,
    options.renotify,
    { ...options.data },
  ]), [
    [
      "Review Web Push",
      "Approval required",
      "topic_456",
      true,
      { route: "/tasks/thread-1" },
    ],
    [
      "Caffold",
      "Approval required",
      "topic_789",
      true,
      { route: "/tasks/thread-2" },
    ],
  ]);
});

test("a waiting Bot notification focuses its open Bot and passes the Bot route", async () => {
  const messages = [];
  const harness = createHarness({ allClients: [
    { url: "https://caffold.test/tasks/internal", async focus() {}, postMessage() {} },
    {
      url: "https://caffold.test/bots/coordinator/browser",
      async focus() {},
      postMessage(message) { messages.push({ ...message }); },
    },
  ] });

  await harness.dispatchExtendable("push", { data: { json: () => ({
    kind: "actionRequired", botId: "coordinator", tag: "topic_123",
  }) } });
  const [, options] = harness.notifications[0];
  await harness.dispatchExtendable("notificationclick", {
    notification: { data: options.data, close() {} },
  });
  assert.deepEqual(messages, [
    { type: "caffold:notification-activation", route: "/bots/coordinator" },
  ]);
  assert.deepEqual(harness.openedWindows, []);
});

test("drops malformed, content-bearing, and unsafe-route waiting payloads", async () => {
  const harness = createHarness();
  for (const payload of [
    { kind: "actionRequired", taskId: "thread", botId: "owner", tag: "tag" },
    { kind: "actionRequired", botId: "", tag: "tag" },
    { kind: "actionRequired", botId: "../settings", tag: "tag" },
    { kind: "actionRequired", botId: "new", tag: "tag" },
    { kind: "actionRequired", botId: 12, tag: "tag" },
    { kind: "actionRequired", taskId: "../settings", tag: "tag" },
    { kind: "actionRequired", taskId: "thread", tag: "not a tag" },
    { kind: "actionRequired", taskId: "thread", taskName: "unsafe\nname", tag: "tag" },
    { kind: "unknownNotice", taskId: "thread", tag: "tag" },
    { kind: "actionRequired", tag: "tag" },
  ]) {
    await harness.dispatchExtendable("push", {
      data: { json: () => payload },
    });
  }
  assert.deepEqual(harness.notifications, []);
});

test("drops malformed, content-bearing, and unsafe-route Push payloads", async () => {
  const harness = createHarness();
  for (const payload of [
    { taskId: "thread", botId: "owner", turnId: "turn", status: "completed", tag: "tag" },
    { botId: null, turnId: "turn", status: "completed", tag: "tag" },
    { botId: "a/b", turnId: "turn", status: "completed", tag: "tag" },
    { botId: "\ud800", turnId: "turn", status: "completed", tag: "tag" },
    null,
    { taskId: "../settings", turnId: "turn", status: "completed", tag: "tag" },
    { taskId: "thread", turnId: "turn", status: "running", tag: "tag" },
    { taskId: "thread", turnId: "turn", status: "failed", tag: "not a topic" },
    {
      taskId: "thread",
      turnId: "turn",
      status: "failed",
      taskName: "unsafe\nname",
      tag: "tag",
    },
  ]) {
    await harness.dispatchExtendable("push", {
      data: { json: () => payload },
    });
  }
  await harness.dispatchExtendable("push", {
    data: { json: () => { throw new Error("bad data"); } },
  });
  assert.deepEqual(harness.notifications, []);
});

function clickNotification(harness) {
  return harness.dispatchExtendable("notificationclick", {
    notification: { data: { route: "/tasks/private-task" }, close() {} },
  });
}

async function sampleWork(harness) {
  const replies = [];
  await harness.dispatchExtendable("message", {
    data: { type: "caffold:get-update-work" },
    ports: [{ postMessage: (reply) => replies.push(reply) }],
  });
  return replies;
}

const taskUrl = "https://caffold.test/tasks/private-task";

function navigateToNotification(harness, resultingClientId, url = taskUrl) {
  return harness.dispatchFetch({ method: "GET", mode: "navigate", destination: "document", url }, resultingClientId);
}

function announceStartup(harness, id, url = taskUrl, frameType = "top-level") {
  return harness.dispatchExtendable("message", {
    data: { type: "caffold:startup-ready" },
    source: { id, url, type: "window", frameType },
  });
}

test("a matching startup releases the click once and a late result only updates its report", async () => {
  let now = 0;
  const opening = deferred();
  const called = deferred();
  const saved = deferred();
  const harness = createHarness({
    performance: { now: () => now },
    get openWindowResult() { called.resolve(); return opening.promise; },
    onPut: () => { if (harness.puts.length === 2) saved.resolve(); },
  });
  const click = clickNotification(harness);
  await called.promise;
  now = 182;
  await navigateToNotification(harness, "private-client");
  now = 391;
  await announceStartup(harness, "private-client");
  await click;
  assert.equal((await sampleWork(harness))[0].work, "none observed");
  assert.equal(harness.puts.length, 1);
  const first = await harness.puts[0].response.text();
  assert.match(first, /candidates=0, openWindow \+0ms, navigation \+182ms, wait: document startup \+391ms, API: unobserved/);
  assert.doesNotMatch(first, /private|tasks|https/);
  now = 500;
  opening.resolve({ id: "private-client" });
  await saved.promise;
  assert.equal(await harness.puts[1].response.text(), first.replace("unobserved", "ok +500ms"));
  assert.deepEqual(harness.openedWindows, ["/tasks/private-task"]);
});

test("only the matching top-level navigation and its own startup release the wait", async () => {
  const opening = deferred();
  const called = deferred();
  const harness = createHarness({
    get openWindowResult() { called.resolve(); return opening.promise; },
  });
  const click = clickNotification(harness);
  await called.promise;
  await announceStartup(harness, "other");
  await navigateToNotification(harness, "other", taskUrl + "?secret");
  await announceStartup(harness, "other");
  await harness.dispatchFetch({ method: "GET", url: taskUrl, mode: "cors" }, "other");
  await announceStartup(harness, "other");
  await navigateToNotification(harness, "destination");
  await navigateToNotification(harness, "other");
  await announceStartup(harness, "other");
  await harness.dispatchExtendable("message", {
    data: { type: "caffold:get-startup-module-count" },
    source: { id: "destination", url: taskUrl, type: "window", frameType: "top-level" },
    ports: [{ postMessage() {} }],
  });
  await announceStartup(harness, "destination", taskUrl, "nested");
  await announceStartup(harness, "destination", taskUrl + "/other");
  assert.equal(harness.puts.length, 0);
  const [sample] = await sampleWork(harness);
  assert.match(sample.work, /openWindow pending/);
  await announceStartup(harness, "destination");
  await click;
  assert.match(await harness.puts.at(-1).response.text(), /delayed handoff .*wait: document startup/);
  assert.equal(harness.openedWindows.length, 1);
});

test("API settlement ends a Bot navigation before startup without recording a normal click", async () => {
  const opening = deferred();
  const called = deferred();
  const harness = createHarness({
    get openWindowResult() { called.resolve(); return opening.promise; },
  });
  const route = "/bots/test-bot";
  const url = "https://caffold.test" + route;
  const click = harness.dispatchExtendable("notificationclick", {
    notification: { data: { route }, close() {} },
  });
  await called.promise;
  await navigateToNotification(harness, "destination", url);
  opening.resolve({});
  await click;
  await announceStartup(harness, "destination", url);
  assert.deepEqual(harness.openedWindows, [route]);
  assert.equal(harness.puts.length, 0);
  assert.equal((await sampleWork(harness))[0].work, "none observed");
});

test("a late API result cannot overwrite a later click's report", async () => {
  const opening = deferred();
  const called = deferred();
  const harness = createHarness({
    get openWindowResult() {
      called.resolve();
      return harness.openedWindows.length === 1 ? opening.promise : null;
    },
  });
  const click = clickNotification(harness);
  await called.promise;
  await navigateToNotification(harness, "destination");
  await announceStartup(harness, "destination");
  await click;
  await clickNotification(harness);
  opening.resolve({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(harness.puts.length, 2);
  assert.match(await harness.puts.at(-1).response.text(), /API: null/);
});

test("an ambiguous navigation cannot complete two clicks or let the older outcome replace the newer one", async () => {
  const first = deferred();
  const second = Promise.withResolvers();
  const both = deferred();
  const queue = [first, second];
  const harness = createHarness({
    get openWindowResult() {
      const next = queue.shift();
      if (!queue.length) both.resolve();
      return next.promise;
    },
  });
  const one = clickNotification(harness);
  const two = clickNotification(harness);
  await both.promise;
  await navigateToNotification(harness, "destination");
  await announceStartup(harness, "destination");
  const [sample] = await sampleWork(harness);
  assert.equal(sample.work.match(/openWindow pending/g).length, 2);
  second.reject(new DOMException("sensitive details", "InvalidAccessError"));
  await two;
  first.resolve(null);
  await one;
  const report = await harness.puts.at(-1).response.text();
  assert.match(report, /API: failed InvalidAccessError/);
  assert.doesNotMatch(report, /sensitive|destination|private|navigation/);
});

test("one exceptional slot survives normal clicks and is replaced by the next exception", async () => {
  const responses = [{}, null, {}, {}];
  const harness = createHarness({
    get openWindowResult() {
      if (!responses.length) throw new Error("private contents");
      return responses.shift();
    },
  });
  await clickNotification(harness);
  assert.equal(harness.puts.length, 0);
  await clickNotification(harness);
  assert.match(await harness.puts[0].response.text(), /wait: API, API: null/);
  await clickNotification(harness);
  await clickNotification(harness);
  assert.equal(harness.puts.length, 1);
  await clickNotification(harness);
  assert.equal(harness.puts.length, 2);
  assert.equal(harness.puts[1].path, harness.puts[0].path);
  assert.equal(harness.puts[1].cache, harness.puts[0].cache);
  const stored = await harness.puts[1].response.text();
  assert.match(stored, /API: failed \+\d+ms/);
  assert.doesNotMatch(stored, /private|contents|tasks|https/);
});

test("a delay sample survives even when the API later succeeds", async () => {
  const opening = deferred();
  const called = deferred();
  const saved = deferred();
  const harness = createHarness({
    get openWindowResult() { called.resolve(); return opening.promise; },
    onPut: saved.resolve,
  });
  const click = clickNotification(harness);
  await called.promise;
  await sampleWork(harness);
  await saved.promise;
  assert.match(await harness.puts[0].response.text(), /delayed handoff .*wait: pending, API: unobserved/);
  opening.resolve({});
  await click;
  assert.match(await harness.puts.at(-1).response.text(), /delayed handoff .*wait: API, API: ok/);
});

test("failed or stalled diagnostic storage cannot indefinitely extend a click", async () => {
  for (const onPut of [() => { throw new Error("no storage"); }, () => new Promise(() => {})]) {
    const harness = createHarness({ onPut, openWindowResult: null });
    await clickNotification(harness);
    assert.equal((await sampleWork(harness))[0].work, "none observed");
    assert.equal(harness.openedWindows.length, 1);
  }
});

test("a sampled click reports each wait and its late outcome without opening a second window", async () => {
  let now = 100;
  const windows = deferred();
  const focusing = deferred();
  const focused = Promise.withResolvers();
  const opening = deferred();
  const opened = deferred();
  const harness = createHarness({
    performance: { now: () => now },
    allClients: windows.promise,
    get openWindowResult() { opened.resolve(); return opening.promise; },
  });

  const click = clickNotification(harness);
  now += 5_000;
  const enumeration = await sampleWork(harness);
  assert.match(enumeration[0].work, /open notification \(5000 ms\) #1 matchAll pending \(5000 ms\)/);
  assert.equal(enumeration[0].watching, true);

  const client = {
    url: "https://caffold.test/tasks/private-task?secret",
    visibilityState: "hidden",
    focused: false,
    focus() { focusing.resolve(); return focused.promise; },
  };
  windows.resolve([client, {
    ...client,
    async focus() {},
    postMessage() { throw new Error("private content"); },
  }]);
  await focusing.promise;
  now += 200;
  const focus = await sampleWork(harness);
  assert.match(focus[0].work, /matchAll ok, candidates=2 \(5000 ms\) -> focus 1\/2 hidden focused=false pending \(200 ms\)/);
  assert.deepEqual(harness.openedWindows, []);

  focused.reject(new DOMException("private-task", "NotFoundError"));
  await opened.promise;
  now += 300;
  const open = await sampleWork(harness);
  assert.match(open[0].work, /focus 1\/2 .*failed NotFoundError .*focus 2\/2 .*ok .*postMessage failed .*openWindow pending \(300 ms\)/);
  assert.equal(enumeration.length, 1);

  opening.resolve(null);
  await click;
  for (const replies of [enumeration, focus, open]) {
    assert.equal(replies.length, 2);
    assert.equal(replies[1].watching, false);
    assert.match(replies[1].work, /#1 finished \(5500 ms\).*openWindow null \(300 ms\)/);
    assert.doesNotMatch(JSON.stringify(replies), /private|secret|https|tasks/);
  }
  assert.deepEqual(harness.openedWindows, ["/tasks/private-task"]);
  assert.equal((await sampleWork(harness))[0].work, "none observed");
});

test("a failed enumeration still rejects the click and a failed open is best-effort", async () => {
  const windows = Promise.withResolvers();
  const harness = createHarness({ allClients: windows.promise });
  const click = clickNotification(harness);
  const enumeration = await sampleWork(harness);
  windows.reject(new Error("private message"));
  await assert.rejects(click, /private message/);
  assert.match(enumeration[1].work, /matchAll failed/);
  assert.doesNotMatch(enumeration[1].work, /private/);
  assert.deepEqual(harness.openedWindows, []);

  const opening = Promise.withResolvers();
  const opened = deferred();
  const empty = createHarness({
    get openWindowResult() { opened.resolve(); return opening.promise; },
  });
  const fallback = clickNotification(empty);
  await opened.promise;
  const sampled = await sampleWork(empty);
  assert.match(sampled[0].work, /candidates=0 .*openWindow pending/);
  opening.reject(new DOMException("private-task", "InvalidAccessError"));
  await fallback;
  assert.match(sampled[1].work, /openWindow failed InvalidAccessError/);
  assert.doesNotMatch(sampled[1].work, /private/);
  assert.equal(empty.openedWindows.length, 1);
});

test("concurrent sampled clicks can finish in reverse order", async () => {
  const first = deferred();
  const second = deferred();
  const queue = [first, second];
  const focusing = deferred();
  let sent = 0;
  const harness = createHarness({ allClients: [{
    url: "https://caffold.test/settings",
    focused: true,
    visibilityState: "visible",

    focus() {
      const next = queue.shift();
      if (queue.length === 0) focusing.resolve();
      return next.promise;
    },

    postMessage() { sent++; },
  }] });

  const one = clickNotification(harness);
  const two = clickNotification(harness);
  await focusing.promise;
  const replies = await sampleWork(harness);
  assert.match(replies[0].work, /#1 .*focus 1\/1 visible focused=true pending.*#2 .*pending/);

  second.resolve();
  await two;
  assert.match(replies[1].work, /#2 finished .*postMessage sent/);
  assert.equal(replies[1].watching, true);

  first.resolve();
  await one;
  assert.match(replies[2].work, /#1 finished .*postMessage sent/);
  assert.equal(replies[2].watching, false);
  assert.equal(sent, 2);
  assert.deepEqual(harness.openedWindows, []);
});

test("notification click focuses a client already showing the matching task", async () => {
  const focused = [];
  const navigated = [];
  const messages = [];
  const other = {
    url: "https://caffold.test/settings",
    async focus() { focused.push("other"); },
    async navigate(route) { navigated.push(route); return this; },
    postMessage(message) { messages.push(["other", message]); },
  };
  const matching = {
    url: "https://caffold.test/tasks/thread%201/review",
    async focus() { focused.push("matching"); },
    async navigate(route) { navigated.push(route); return this; },
    postMessage(message) { messages.push(["matching", message]); },
  };
  const harness = createHarness({ allClients: [other, matching] });

  let closed = false;
  await harness.dispatchExtendable("notificationclick", {
    notification: {
      data: { route: "/tasks/thread%201" },
      close() { closed = true; },
    },
  });
  assert.equal(closed, true);
  assert.deepEqual(focused, ["matching"]);
  assert.deepEqual(navigated, []);
  assert.equal(messages.length, 1);
  assert.equal(messages[0][0], "matching");
  assert.equal(messages[0][1].type, "caffold:notification-activation");
  assert.equal(messages[0][1].route, "/tasks/thread%201");
  assert.deepEqual(harness.openedWindows, []);
});

test("notification click hands its Task route to a window showing another surface", async () => {
  const focused = [];
  const navigated = [];
  const messages = [];
  const existing = {
    url: "https://caffold.test/settings",
    async focus() { focused.push("existing"); },
    async navigate(route) { navigated.push(route); return this; },
    postMessage(message) { messages.push(message); },
  };
  const harness = createHarness({ allClients: [existing] });

  await harness.dispatchExtendable("notificationclick", {
    notification: { data: { route: "/tasks/thread-2" }, close() {} },
  });
  assert.deepEqual(focused, ["existing"]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, "caffold:notification-activation");
  assert.equal(messages[0].route, "/tasks/thread-2");
  assert.deepEqual(navigated, []);
  assert.deepEqual(harness.openedWindows, []);
});

test("notification click opens a new window when no client can be focused", async () => {
  const navigated = [];
  const stale = {
    url: "https://caffold.test/tasks/thread-4",
    async focus() { throw new Error("closed"); },
    async navigate(route) { navigated.push(route); return this; },
  };
  const harness = createHarness({ allClients: [stale] });

  await harness.dispatchExtendable("notificationclick", {
    notification: { data: { route: "/tasks/thread-4" }, close() {} },
  });
  assert.deepEqual(harness.openedWindows, ["/tasks/thread-4"]);
  assert.deepEqual(navigated, []);

  const empty = createHarness();
  await empty.dispatchExtendable("notificationclick", {
    notification: { data: { route: "/tasks/thread-3" }, close() {} },
  });
  assert.deepEqual(empty.openedWindows, ["/tasks/thread-3"]);
});

test("notification click ignores unsafe addresses and routes outside conversations", async () => {
  const harness = createHarness();
  for (const route of [
    "https://evil.test/tasks/thread",
    "/settings",
    "/tasks/thread/../../settings",
    "/tasks/thread?prompt=secret",
    "https://evil.test/bots/owner",
    "/bots/new",
    "/bots/owner/browser",
    "/bots/owner/../other",
    "/bots/owner?prompt=secret",
    "/bots/owner#fragment",
    "/bots/%2F",
    "/bots/%zz",
  ]) {
    await harness.dispatchExtendable("notificationclick", {
      notification: { data: { route }, close() {} },
    });
  }
  assert.deepEqual(harness.openedWindows, []);
});
