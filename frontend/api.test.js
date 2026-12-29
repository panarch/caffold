import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import {
  createTaskFork,
  discardTaskUploads,
  deleteTask,
  forkTask,
  getCurrentPlan,
  getHealth,
  getNote,
  getNotes,
  getTask,
  getTaskStoreStatus,
  getTasks,
  killTerminal,
  liveUpdatesUrl,
  openTerminal,
  previewTaskForkSource,
  reorderSection,
  reorderTask,
  sendTaskPrompt,
  TASK_ABSENCE,
  taskAbsence,
  terminalSocketUrl,
  updateLiveSubscriptions,
  uploadTaskFile,
} from "./api.js";
import { CAFFOLD_ORIGIN_REACHABLE_EVENT } from "./origin-reachability.js";
import { FakeUploadRequest } from "./tests/support/upload-request.js";

const originalBrowserGlobals = {
  fetch: globalThis.fetch,
  window: globalThis.window,
  XMLHttpRequest: globalThis.XMLHttpRequest,
};

afterEach(() => {
  for (const [name, value] of Object.entries(originalBrowserGlobals)) {
    if (value === undefined) {
      delete globalThis[name];
    } else {
      globalThis[name] = value;
    }
  }
});

function installBrowserHarness(fetchImplementation) {
  const windowTarget = Object.assign(new EventTarget(), {
    clearTimeout,
    location: { origin: "http://127.0.0.1" },
    setTimeout,
  });
  globalThis.window = windowTarget;
  globalThis.fetch = fetchImplementation;
  return windowTarget;
}

function jsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
  };
}

test("broken deletion confirms one worktree and preserves structured refusal actions", async () => {
  const body = { code: "managed_worktree_missing", message: "folder is missing", allowedActions: ["deleteTask"],
    worktreeId: "worktree-uuid", worktreePath: "/managed/worktree-uuid", worktreeMissing: true };
  let request;
  installBrowserHarness((url, options) => {
    request = { url, options };
    return jsonResponse({ error: body }, { ok: false, status: 409 });
  });
  const confirmation = { confirmBrokenWorktreeDeletion: true, expectedWorktreeId: body.worktreeId };

  await assert.rejects(deleteTask("broken task", confirmation), (error) => {
    assert.equal(error.status, 409);
    for (const [key, value] of Object.entries(body)) assert.deepEqual(error[key], value);
    return true;
  });
  assert.equal(request.url.pathname, "/api/tasks/broken%20task");
  assert.equal(request.options.method, "DELETE");
  assert.deepEqual(JSON.parse(request.options.body), confirmation);
});

test("a Task request refused as archived or missing names the absence", async () => {
  const refusals = [
    [409, "task_archived", TASK_ABSENCE.ARCHIVED],
    [404, "task_not_found", TASK_ABSENCE.NOT_FOUND],
    [400, "task_not_archived", null],
    [502, "agent_error", null],
  ];
  for (const [status, code, absence] of refusals) {
    installBrowserHarness(() =>
      jsonResponse({ error: { code, message: code } }, { ok: false, status }),
    );
    await assert.rejects(getTask("thread-a"), (error) => {
      assert.equal(taskAbsence(error), absence, code);
      return true;
    });
  }
  assert.equal(taskAbsence(null), null);
});

test("Task history cancellation reaches its own HTTP request", async () => {
  let received;
  installBrowserHarness((url, options) => {
    received = { url, signal: options.signal };
    return new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    });
  });

  const controller = new AbortController();
  const pending = getTask("task with spaces", "older", { signal: controller.signal });
  assert.equal(received.url.pathname, "/api/tasks/task%20with%20spaces");
  assert.equal(received.url.searchParams.get("cursor"), "older");
  assert.equal(received.signal, controller.signal);

  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("Notes reads go to their own endpoints with the caller's cancellation", async () => {
  const received = [];
  installBrowserHarness((url, options) => {
    received.push({ url, signal: options.signal, method: options.method });
    return Promise.resolve(jsonResponse({ directories: [], notes: [] }));
  });
  const controller = new AbortController();

  await getNotes("", controller.signal);
  await getNotes("directory with spaces", controller.signal);
  await getNote("note with spaces", controller.signal);

  assert.deepEqual(
    received.map(({ url, signal, method }) => [
      `${url.pathname}${url.search}`,
      signal === controller.signal,
      method,
    ]),
    [
      ["/api/notes", true, "GET"],
      ["/api/notes?directoryId=directory+with+spaces", true, "GET"],
      ["/api/notes/note%20with%20spaces", true, "GET"],
    ],
  );
});

test("a current-plan read honors both its caller cancellation and its timeout", async () => {
  const timers = [];
  const cleared = [];
  const windowTarget = installBrowserHarness((url, options) =>
    new Promise((resolve, reject) => {
      const abort = () => reject(new DOMException("aborted", "AbortError"));
      if (options.signal.aborted) {
        abort();
      } else {
        options.signal.addEventListener("abort", abort, { once: true });
      }
    })
  );
  windowTarget.setTimeout = (callback, delay) => {
    timers.push({ callback, delay });
    return timers.length;
  };
  windowTarget.clearTimeout = (id) => {
    cleared.push(id);
  };

  const timedOut = getCurrentPlan("task", new AbortController().signal);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 30_000);
  timers[0].callback();
  await assert.rejects(timedOut, {
    code: "request_timeout",
    message: "Request timed out.",
  });

  const controller = new AbortController();
  const cancelled = getCurrentPlan("task", controller.signal);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });

  await assert.rejects(getCurrentPlan("task", controller.signal), {
    name: "AbortError",
  });
  assert.deepEqual(cleared, [1, 2, 3]);
});

test("the Task list, Task-store readiness, and live subscriptions give up after thirty seconds without an answer", async () => {
  const publish = () =>
    updateLiveSubscriptions("connection", {
      controlRevision: 1,
      taskList: null,
      taskDetail: null,
      watches: [],
    });
  for (const read of [getTasks, getTaskStoreStatus, publish]) {
    const timers = [];
    const windowTarget = installBrowserHarness((_url, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      })
    );
    windowTarget.setTimeout = (callback, delay) => {
      timers.push({ callback, delay });
      return timers.length;
    };
    windowTarget.clearTimeout = () => {};

    const pending = read();
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 30_000);
    timers[0].callback();
    await assert.rejects(pending, { code: "request_timeout", status: 0 });
  }
});

test("reports origin reachability for a received API response", async () => {
  const windowTarget = installBrowserHarness(async () =>
    jsonResponse({ status: "ok" })
  );
  let reachable = 0;
  windowTarget.addEventListener(CAFFOLD_ORIGIN_REACHABLE_EVENT, () => {
    reachable += 1;
  });

  assert.deepEqual(await getHealth(), { status: "ok" });
  assert.equal(reachable, 1);
});

test("treats an HTTP error response as origin reachability", async () => {
  const windowTarget = installBrowserHarness(async () =>
    jsonResponse(
      { error: { message: "Service unavailable." } },
      { ok: false, status: 503 },
    )
  );
  let reachable = 0;
  windowTarget.addEventListener(CAFFOLD_ORIGIN_REACHABLE_EVENT, () => {
    reachable += 1;
  });

  await assert.rejects(getHealth(), /Service unavailable/);
  assert.equal(reachable, 1);
});

test("does not report reachability for a network exception", async () => {
  const windowTarget = installBrowserHarness(async () => {
    throw new TypeError("Failed to fetch");
  });
  let reachable = 0;
  windowTarget.addEventListener(CAFFOLD_ORIGIN_REACHABLE_EVENT, () => {
    reachable += 1;
  });

  await assert.rejects(getHealth(), /Failed to fetch/);
  assert.equal(reachable, 0);
});

test("sends the Task reorder target under the existing API key", async () => {
  let request;
  installBrowserHarness(async (url, options) => {
    request = { url: String(url), body: JSON.parse(options.body) };
    return jsonResponse({ changed: true });
  });

  await reorderTask("task/one", "task two");
  assert.deepEqual(request, {
    url: "http://127.0.0.1/api/tasks/task%2Fone/reorder",
    body: { beforeTaskId: "task two" },
  });

  await reorderTask("task/one", null);
  assert.deepEqual(request.body, { beforeTaskId: null });
});

test("serializes Section reorder intent at the API owner", async () => {
  const requests = [];
  installBrowserHarness(async (url, options) => {
    requests.push({ url: `${url}`, options });
    return jsonResponse({ changed: true });
  });

  await reorderSection("section/one", "section two");
  await reorderSection("section/one", null);

  assert.deepEqual(requests, [
    {
      url: "http://127.0.0.1/api/tasks/sections/section%2Fone/reorder",
      options: {
        method: "POST",
        headers: { "content-type": "application/json", "x-caffold": "1" },
        body: JSON.stringify({ beforeSectionId: "section two" }),
      },
    },
    {
      url: "http://127.0.0.1/api/tasks/sections/section%2Fone/reorder",
      options: {
        method: "POST",
        headers: { "content-type": "application/json", "x-caffold": "1" },
        body: JSON.stringify({ beforeSectionId: null }),
      },
    },
  ]);
});

test("publishes one complete live subscription snapshot to its connection", async () => {
  const requests = [];
  installBrowserHarness(async (url, options) => {
    requests.push({ url: `${url}`, options });
    return jsonResponse(null, { status: 204 });
  });
  const subscriptions = {
    controlRevision: 3,
    taskList: { generation: 1 },
    taskDetail: null,
    watches: [],
  };

  assert.equal(liveUpdatesUrl(), "/api/live");
  await updateLiveSubscriptions("connection/id", subscriptions);

  assert.equal(requests.length, 1);
  assert.ok(requests[0].options.signal instanceof AbortSignal);
  assert.deepEqual(
    {
      ...requests[0],
      options: { ...requests[0].options, signal: undefined },
    },
    {
      url: "http://127.0.0.1/api/live/connection%2Fid/subscriptions",
      options: {
        method: "PUT",
        signal: undefined,
        headers: { "content-type": "application/json", "x-caffold": "1" },
        body: JSON.stringify(subscriptions),
      },
    },
  );
});

test("forks the encoded managed Task id into the chosen directory", async () => {
  const requests = [];
  installBrowserHarness(async (url, options) => {
    requests.push({ url: `${url}`, options });
    return jsonResponse({ taskId: "child" });
  });

  assert.deepEqual(
    await forkTask("source/thread", { cwd: "Users/me/other" }),
    { taskId: "child" },
  );
  assert.deepEqual(requests, [
    {
      url: "http://127.0.0.1/api/tasks/source%2Fthread/fork",
      options: {
        method: "POST",
        headers: { "content-type": "application/json", "x-caffold": "1" },
        body: JSON.stringify({ cwd: "Users/me/other" }),
      },
    },
  ]);
});

test("keeps external fork preview and creation on their dedicated API boundary", async () => {
  const requests = [];
  installBrowserHarness(async (url, options) => {
    requests.push({ url: `${url}`, options });
    return jsonResponse({ sourceId: "source", taskId: "child" });
  });
  const controller = new AbortController();

  await previewTaskForkSource(
    { provider: "codex", sourceId: "source" },
    controller.signal,
  );
  await createTaskFork({
    provider: "codex",
    sourceId: "source",
    sectionId: "section-one",
  });

  assert.deepEqual(requests, [
    {
      url: "http://127.0.0.1/api/task-forks/preview",
      options: {
        method: "POST",
        signal: controller.signal,
        headers: { "content-type": "application/json", "x-caffold": "1" },
        body: JSON.stringify({ provider: "codex", sourceId: "source" }),
      },
    },
    {
      url: "http://127.0.0.1/api/task-forks",
      options: {
        method: "POST",
        headers: { "content-type": "application/json", "x-caffold": "1" },
        body: JSON.stringify({
          provider: "codex",
          sourceId: "source",
          sectionId: "section-one",
        }),
      },
    },
  ]);
});

function installUploadHarness() {
  FakeUploadRequest.sent = [];
  globalThis.XMLHttpRequest = FakeUploadRequest;
  return installBrowserHarness(() => Promise.reject(new Error("fetch is not used")));
}

test("an upload puts the file's own bytes at its send folder and reports progress", async () => {
  const windowTarget = installUploadHarness();
  let reachable = 0;
  windowTarget.addEventListener(CAFFOLD_ORIGIN_REACHABLE_EVENT, () => {
    reachable += 1;
  });
  const file = { size: 10 };
  const progress = [];

  const pending = uploadTaskFile("task 1", "20260926-153012-a1b2", "server log.txt", file, {
    onProgress: (loaded) => progress.push(loaded),
  });
  const [request] = FakeUploadRequest.sent;
  request.progress(4);
  request.progress(10);
  request.respond(201, { path: ".caffold/uploads/20260926-153012-a1b2/server log.txt" });

  assert.deepEqual(await pending, {
    path: ".caffold/uploads/20260926-153012-a1b2/server log.txt",
  });
  assert.equal(request.method, "PUT");
  assert.equal(
    request.url,
    "/api/tasks/task%201/uploads/20260926-153012-a1b2/server%20log.txt",
  );
  assert.equal(request.headers["content-type"], "application/octet-stream");
  assert.equal(request.body, file);
  assert.deepEqual(progress, [4, 10]);
  assert.equal(reachable, 1);
});

test("an upload the server refuses carries the server's reason", async () => {
  installUploadHarness();
  const pending = uploadTaskFile("task", "20260926-153012-a1b2", "log.txt", {});
  FakeUploadRequest.sent[0].respond(409, {
    error: { code: "upload_exists", message: "log.txt was already uploaded in this send" },
  });

  await assert.rejects(pending, {
    code: "upload_exists",
    status: 409,
    message: "log.txt was already uploaded in this send",
  });
});

test("an upload that cannot reach Caffold says so", async () => {
  installUploadHarness();
  const pending = uploadTaskFile("task", "20260926-153012-a1b2", "log.txt", {});
  FakeUploadRequest.sent[0].dispatchEvent(new Event("error"));

  await assert.rejects(pending, { code: "upload_unreachable", status: 0 });
});

test("an upload stops when its sender cancels, before or during the transfer", async () => {
  installUploadHarness();
  const controller = new AbortController();
  const pending = uploadTaskFile("task", "20260926-153012-a1b2", "log.txt", {}, {
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError", code: "upload_cancelled" });

  await assert.rejects(
    uploadTaskFile("task", "20260926-153012-a1b2", "log.txt", {}, { signal: controller.signal }),
    { name: "AbortError", code: "upload_cancelled" },
  );
  assert.equal(FakeUploadRequest.sent.length, 1, "an already cancelled upload opens no request");
});

test("a prompt names its uploaded pictures by path, and a discarded send removes its folder", async () => {
  const received = [];
  installBrowserHarness((url, options) => {
    received.push({ url, method: options.method, body: options.body });
    return Promise.resolve(jsonResponse({ taskId: "task" }));
  });

  await sendTaskPrompt("task", "Look", { model: "m" }, [".caffold/uploads/f/a.png"]);
  await discardTaskUploads("task 1", "20260926-153012-a1b2");

  assert.deepEqual(JSON.parse(received[0].body), {
    prompt: "Look",
    imagePaths: [".caffold/uploads/f/a.png"],
    model: "m",
  });
  assert.equal(received[1].method, "DELETE");
  assert.equal(
    received[1].url.pathname,
    "/api/tasks/task%201/uploads/20260926-153012-a1b2",
  );
});

test("a terminal names its Task or Section on every request", async () => {
  const requests = [];
  installBrowserHarness(async (url, options) => {
    requests.push({ url: `${url}`, method: options.method, body: options.body });
    return { ok: true, status: 204, json: async () => null };
  });

  await openTerminal({
    subject: { kind: "task", id: "thread/1" },
    cwd: "projects/app",
    cols: 100,
    rows: 40,
  });
  await killTerminal({ kind: "section", id: "section-1" });

  assert.deepEqual(requests, [
    {
      url: "http://127.0.0.1/api/terminal",
      method: "POST",
      body: JSON.stringify({
        task: "thread/1",
        cwd: "projects/app",
        cols: 100,
        rows: 40,
      }),
    },
    {
      url: "http://127.0.0.1/api/terminal?section=section-1",
      method: "DELETE",
      body: undefined,
    },
  ]);
});

test("the terminal socket follows the page's scheme", () => {
  installBrowserHarness(() => {});
  assert.equal(
    terminalSocketUrl(
      { kind: "task", id: "thread 1" },
      { mode: "take", tab: "tab-1", cols: 80, rows: 24 },
    ),
    "ws://127.0.0.1/api/terminal/socket?task=thread+1&mode=take&tab=tab-1&cols=80&rows=24",
  );

  window.location.origin = "https://caffold.example.ts.net";
  assert.equal(
    terminalSocketUrl(
      { kind: "section", id: "s" },
      { mode: "resume", tab: "tab-1", cols: 2, rows: 1 },
    ),
    "wss://caffold.example.ts.net/api/terminal/socket?section=s&mode=resume&tab=tab-1&cols=2&rows=1",
  );
});
