import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import { TaskDetailSession } from "./conversation-session.js";
import { TASK_TRANSPORT_STATE } from "./runtime-state.js";

const originalBrowserGlobals = {
  document: globalThis.document,
  window: globalThis.window,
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

function installBrowserHarness() {
  const sources = [];
  const sourceWaiters = new Map();

  class MockSubscription {
    constructor(threadId, listener) {
      this.threadId = threadId;
      this.listener = listener;
      this.closed = false;
      const index = sources.push(this) - 1;
      sourceWaiters.get(index)?.(this);
      sourceWaiters.delete(index);
    }

    emit(type, payload = null) {
      this.listener.onEvent?.(type, payload);
    }

    emitOpen() {
      this.listener.onOpen?.();
    }

    emitError({ closed = false, physical = false } = {}) {
      this.listener.onError?.(new Error("unavailable"), { closed, physical });
    }

    emitRefusal(code) {
      const error = new Error(code);
      error.code = code;
      this.listener.onError?.(error, { closed: true, physical: false });
    }

    close() {
      this.closed = true;
    }

    retry() {
      return !this.closed;
    }
  }

  globalThis.window = {
    location: { origin: "http://127.0.0.1" },
    setTimeout,
    clearTimeout,
  };
  globalThis.document = { visibilityState: "visible" };

  return {
    sources,
    subscribe(threadId, listener) {
      return new MockSubscription(threadId, listener);
    },
    waitForSource(index) {
      if (sources[index]) {
        return Promise.resolve(sources[index]);
      }
      return new Promise((resolve) => sourceWaiters.set(index, resolve));
    },
  };
}

function detail(
  threadId,
  revision,
  { readable = true, eventRevision = 0 } = {},
) {
  return {
    threadId,
    revision,
    eventRevision,
    syncState: readable ? "ready" : "loading",
    task: readable ? { id: threadId, threadId } : null,
    events: [],
    eventsPage: { nextCursor: null },
  };
}

function syncMessage(
  threadId,
  revision,
  {
    readable = true,
    reason = "stream-bootstrap",
    eventRevision = 0,
  } = {},
) {
  return {
    threadId,
    revision,
    reason,
    detail: detail(threadId, revision, { readable, eventRevision }),
  };
}

function nextTask() {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

function deferred() {
  let resolve;
  const promise = new Promise((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

test("structured worktree errors settle bootstrap without a timeout or provider fallback", async () => {
  for (const initial of [true, false]) {
    const browser = installBrowserHarness();
    const syncs = [];
    let reads = 0;
    const session = new TaskDetailSession({ subscribe: browser.subscribe, onTaskSync: (message) => syncs.push(message),
      loadDetail: async () => { reads += 1; throw new Error("unexpected fallback"); } });
    const acquisition = session.open("broken");
    const source = browser.sources[0];
    source.emitOpen();
    await Promise.resolve();
    if (!initial) source.emit("task-sync", syncMessage("broken", 1, { readable: false }));
    const error = { code: "managed_worktree_not_repository", message: "broken checkout", allowedActions: ["deleteTask"],
      worktreeId: "uuid", worktreePath: "/managed/uuid", worktreeMissing: false };
    source.emit("task-sync", { ...syncMessage("broken", 2, { readable: false, reason: initial ? "stream-bootstrap" : "canonical-source-error" }), error });
    const outcome = await acquisition;
    assert.equal(outcome.ok, false);
    assert.equal(outcome.error.code, error.code);
    assert.deepEqual(outcome.error.allowedActions, ["deleteTask"]);
    assert.equal(outcome.error.worktreeId, "uuid");
    assert.equal(session.phase, "unavailable");
    assert.equal(reads, 0);
    assert.deepEqual(syncs.at(-1).error, error);
    session.deactivate();
  }
});

test("waits for a readable bootstrap and buffers connection-local events", async () => {
  const browser = installBrowserHarness();
  const syncs = [];
  const events = [];
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    onTaskSync: (message) => syncs.push(message),
    onTaskEvent: (message) => events.push(message),
  });

  const acquisition = session.open("thread-a");
  const source = browser.sources[0];
  source.emitOpen();
  await Promise.resolve();
  assert.equal(session.state, TASK_TRANSPORT_STATE.CONNECTING);
  assert.equal(session.phase, "waiting-bootstrap");

  source.emit(
    "task-sync",
    syncMessage("thread-a", 2, { reason: "session-sync" }),
  );
  source.emit("task-event", {
    threadId: "thread-a",
    revision: 2,
    eventRevision: 1,
    event: { id: "before-bootstrap" },
  });
  assert.deepEqual(syncs, []);
  assert.deepEqual(events, []);

  source.emit(
    "task-sync",
    syncMessage("thread-a", 3, { readable: false }),
  );
  source.emit("task-event", {
    threadId: "thread-a",
    revision: 4,
    eventRevision: 2,
    event: { id: "before-readable" },
  });
  assert.equal(syncs.length, 1);
  assert.equal(session.phase, "waiting-readable");
  assert.equal(session.state, TASK_TRANSPORT_STATE.CONNECTING);
  assert.deepEqual(events, []);

  source.emit(
    "task-sync",
    syncMessage("thread-a", 5, { reason: "session-sync" }),
  );
  const outcome = await acquisition;
  await nextTask();
  assert.equal(syncs.length, 2);
  assert.deepEqual(
    events.map((message) => message.event.id),
    ["before-bootstrap", "before-readable"],
  );
  assert.equal(session.phase, "streaming");
  assert.equal(session.state, TASK_TRANSPORT_STATE.READY);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.detail.revision, 5);
  session.deactivate();
});

test("keeps the newest Task state until the conversation is readable, then applies each as it comes", async () => {
  const browser = installBrowserHarness();
  const states = [];
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    onTaskState: (message) => states.push(message.revision),
  });
  const state = (revision) => ({
    threadId: "thread-a",
    revision,
    task: { id: "thread-a", threadId: "thread-a" },
  });

  const acquisition = session.open("thread-a");
  const source = browser.sources[0];
  source.emitOpen();
  await Promise.resolve();
  source.emit("task-sync", syncMessage("thread-a", 1, { readable: false }));
  source.emit("task-state", state(3));
  source.emit("task-state", state(2));
  assert.deepEqual(states, [], "nothing applies before the conversation is readable");

  source.emit("task-sync", syncMessage("thread-a", 2, { reason: "session-bootstrap" }));
  await acquisition;
  assert.deepEqual(states, [3], "only the newest waiting state follows the readable sync");

  source.emit("task-state", state(4));
  assert.deepEqual(states, [3, 4]);
  source.emit("task-state", { ...state(5), threadId: "thread-b" });
  assert.deepEqual(states, [3, 4], "another Task's state is not this conversation's");
  session.deactivate();
});

test("applies one valid bootstrap per connection and rejects duplicates", async () => {
  const browser = installBrowserHarness();
  const syncs = [];
  let rejectNext = true;
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    onTaskSync: (message) => {
      if (rejectNext) {
        rejectNext = false;
        return false;
      }
      syncs.push(message);
      return true;
    },
  });

  session.open("thread-a");
  const source = browser.sources[0];
  source.emitOpen();
  const bootstrap = syncMessage("thread-a", 8);
  source.emit("task-sync", bootstrap);
  source.emit("task-sync", bootstrap);
  source.emit("task-sync", bootstrap);
  await nextTask();

  assert.equal(syncs.length, 1);
  assert.equal(session.state, TASK_TRANSPORT_STATE.READY);
  assert.equal(session.phase, "streaming");
  session.deactivate();
});

test("rejects late inputs from an invalidated Task generation", async () => {
  const browser = installBrowserHarness();
  const syncs = [];
  const events = [];
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    onTaskSync: (message) => syncs.push(message),
    onTaskEvent: (message) => events.push(message),
  });

  session.open("thread-a");
  const sourceA = browser.sources[0];
  sourceA.emitOpen();
  session.open("thread-b");
  const sourceB = browser.sources[1];
  sourceB.emitOpen();

  assert.equal(sourceA.closed, true);
  sourceA.emit("task-sync", syncMessage("thread-a", 1));
  sourceA.emit("task-event", {
    threadId: "thread-a",
    revision: 2,
    eventRevision: 1,
    event: { id: "late-a" },
  });
  sourceB.emit("task-sync", syncMessage("thread-b", 1));
  await nextTask();

  assert.deepEqual(syncs.map((message) => message.threadId), ["thread-b"]);
  assert.deepEqual(events, []);
  assert.equal(session.state, TASK_TRANSPORT_STATE.READY);
  session.deactivate();
});

test("resets or deactivates every incomplete bootstrap phase", () => {
  const browser = installBrowserHarness();
  const session = new TaskDetailSession({ subscribe: browser.subscribe });

  session.open("thread-a");
  assert.equal(session.phase, "waiting-bootstrap");
  session.deactivate();
  assert.equal(session.phase, "inactive");

  session.open("thread-a");
  browser.sources[1].emitOpen();
  browser.sources[1].emit(
    "task-sync",
    syncMessage("thread-a", 1, { readable: false }),
  );
  assert.equal(session.phase, "waiting-readable");
  session.open("thread-a");
  assert.equal(session.phase, "waiting-bootstrap");

  browser.sources[2].emitOpen();
  browser.sources[2].emit(
    "task-sync",
    syncMessage("thread-a", 2, { readable: false }),
  );
  assert.equal(session.phase, "waiting-readable");
  session.deactivate();
  assert.equal(session.phase, "inactive");
});

test("requires a new bootstrap on reconnect and accepts its lower baseline", async () => {
  const browser = installBrowserHarness();
  const syncs = [];
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    onTaskSync: (message) => syncs.push(message),
  });

  session.open("thread-a");
  const source = browser.sources[0];
  source.emitOpen();
  source.emit("task-sync", syncMessage("thread-a", 40));
  await nextTask();

  source.emitError({ physical: true });
  assert.equal(session.state, TASK_TRANSPORT_STATE.RECONNECTING);
  assert.equal(session.phase, "waiting-bootstrap");
  source.emitOpen();
  await Promise.resolve();
  assert.equal(session.state, TASK_TRANSPORT_STATE.RECONNECTING);
  source.emit("task-sync", syncMessage("thread-a", 1));
  await nextTask();

  assert.deepEqual(syncs.map((message) => message.revision), [40, 1]);
  assert.equal(session.state, TASK_TRANSPORT_STATE.READY);
  assert.equal(session.phase, "streaming");
  session.deactivate();
});

test("bounds invalid bootstrap retries and settles the acquisition once", async () => {
  const browser = installBrowserHarness();
  let fallbackCalls = 0;
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    bootstrapTimeoutMs: 1,
    retryDelaysMs: [0, 0],
    loadDetail: async () => {
      fallbackCalls += 1;
      throw new Error("fallback failed");
    },
  });

  const acquisition = session.open("thread-a");
  browser.sources[0].emitOpen();
  (await browser.waitForSource(1)).emitOpen();
  (await browser.waitForSource(2)).emitOpen();
  const outcome = await acquisition;

  assert.equal(browser.sources.length, 3);
  assert.equal(fallbackCalls, 1);
  assert.equal(outcome.ok, false);
  assert.match(outcome.error.message, /fallback failed/);
  assert.equal(session.state, TASK_TRANSPORT_STATE.UNAVAILABLE);
  assert.equal(session.phase, "unavailable");
  session.deactivate();
});

test("uses one readable REST fallback when the live gateway is unavailable", async () => {
  installBrowserHarness();
  const fallbacks = [];
  let fallbackCalls = 0;
  const session = new TaskDetailSession({
    loadDetail: async (threadId) => {
      fallbackCalls += 1;
      return detail(threadId, 1);
    },
    onFallbackDetail: (value, context) => {
      fallbacks.push({ value, context });
      return true;
    },
  });

  const outcome = await session.open("thread-a");
  assert.equal(outcome.ok, true);
  assert.equal(outcome.fallback, true);
  assert.equal(fallbackCalls, 1);
  assert.equal(fallbacks.length, 1);
  assert.equal(fallbacks[0].context.recovery, false);
  assert.equal(session.state, TASK_TRANSPORT_STATE.UNAVAILABLE);
  assert.equal(session.phase, "unavailable");
  session.deactivate();
});

test("falls back after a loading bootstrap and retries from unavailable", async () => {
  const browser = installBrowserHarness();
  const fallbacks = [];
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    retryDelaysMs: [],
    loadDetail: async (threadId) => detail(threadId, 2),
    onFallbackDetail: (value, context) => {
      fallbacks.push({ value, context });
      return true;
    },
  });

  const opening = session.open("thread-a");
  browser.sources[0].emitOpen();
  browser.sources[0].emit(
    "task-sync",
    syncMessage("thread-a", 1, { readable: false }),
  );
  assert.equal(session.phase, "waiting-readable");
  browser.sources[0].emitError({ closed: true });

  const fallback = await opening;
  assert.equal(fallback.ok, true);
  assert.equal(fallback.fallback, true);
  assert.equal(fallbacks.length, 1);
  assert.equal(fallbacks[0].context.recovery, false);
  assert.equal(session.phase, "unavailable");

  const retry = session.retry();
  assert.equal(session.phase, "waiting-bootstrap");
  browser.sources[1].emitOpen();
  browser.sources[1].emit("task-sync", syncMessage("thread-a", 3));
  const outcome = await retry;
  await nextTask();

  assert.equal(outcome.ok, true);
  assert.equal(outcome.source, "stream");
  assert.equal(session.phase, "streaming");
  session.deactivate();
});

test("waits as long as the server reads a conversation once the channel bootstraps", async () => {
  const browser = installBrowserHarness();
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    bootstrapTimeoutMs: 1,
  });

  const opening = session.open("thread-a");
  browser.sources[0].emitOpen();
  browser.sources[0].emit(
    "task-sync",
    syncMessage("thread-a", 1, { readable: false }),
  );
  await nextTask();
  await nextTask();

  assert.equal(browser.sources.length, 1);
  assert.equal(session.state, TASK_TRANSPORT_STATE.READY);
  assert.equal(session.phase, "waiting-readable");
  browser.sources[0].emit(
    "task-sync",
    syncMessage("thread-a", 2, { reason: "session-bootstrap" }),
  );
  const outcome = await opening;
  assert.equal(outcome.ok, true);
  assert.equal(outcome.source, "stream");
  assert.equal(session.phase, "streaming");
  session.deactivate();
});

test("invalidates a pending REST fallback when another Task opens", async () => {
  installBrowserHarness();
  const requests = new Map();
  const applied = [];
  const session = new TaskDetailSession({
    loadDetail: (threadId) => {
      const request = deferred();
      requests.set(threadId, request);
      return request.promise;
    },
    onFallbackDetail: (value) => {
      applied.push(value.threadId);
      return true;
    },
  });

  const openingA = session.open("thread-a");
  assert.equal(session.phase, "rest-fallback");
  const openingB = session.open("thread-b");
  assert.equal(session.phase, "rest-fallback");
  assert.deepEqual(await openingA, { ok: false, stale: true });

  requests.get("thread-a").resolve(detail("thread-a", 1));
  await nextTask();
  assert.deepEqual(applied, []);

  requests.get("thread-b").resolve(detail("thread-b", 1));
  const outcome = await openingB;
  assert.equal(outcome.ok, true);
  assert.deepEqual(applied, ["thread-b"]);
  assert.equal(session.phase, "unavailable");
  session.deactivate();
});

test("deactivation rejects a pending REST fallback", async () => {
  installBrowserHarness();
  const request = deferred();
  let applied = false;
  const session = new TaskDetailSession({
    loadDetail: () => request.promise,
    onFallbackDetail: () => {
      applied = true;
      return true;
    },
  });

  const opening = session.open("thread-a");
  assert.equal(session.phase, "rest-fallback");
  session.deactivate();
  assert.deepEqual(await opening, { ok: false, stale: true });
  request.resolve(detail("thread-a", 1));
  await nextTask();

  assert.equal(applied, false);
  assert.equal(session.phase, "inactive");
});

test("foreground recovery settles only after its readable stream bootstrap", async () => {
  const browser = installBrowserHarness();
  const session = new TaskDetailSession({ subscribe: browser.subscribe });

  session.open("thread-a");
  browser.sources[0].emitOpen();
  browser.sources[0].emit("task-sync", syncMessage("thread-a", 10));
  await nextTask();
  session.suspend();

  let settled = false;
  const recovery = session.recover().then((outcome) => {
    settled = true;
    return outcome;
  });
  const replacement = browser.sources[1];
  replacement.emitOpen();
  replacement.emit(
    "task-sync",
    syncMessage("thread-a", 1, { readable: false }),
  );
  await nextTask();
  assert.equal(settled, false);
  assert.equal(session.state, TASK_TRANSPORT_STATE.READY);
  assert.equal(session.phase, "waiting-readable");

  replacement.emit(
    "task-sync",
    syncMessage("thread-a", 2, { reason: "session-sync" }),
  );
  const outcome = await recovery;
  await nextTask();
  assert.equal(outcome.ok, true);
  assert.equal(outcome.detail.revision, 2);
  assert.equal(session.state, TASK_TRANSPORT_STATE.READY);
  assert.equal(session.phase, "streaming");
  session.deactivate();
});

function refusal(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

test("ends an opening at absent when its channel is refused as archived and keeps it until opened again", async () => {
  const browser = installBrowserHarness();
  const absences = [];
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    onSubjectAbsent: (absence) => absences.push(absence),
  });

  const opening = session.open("thread-a");
  browser.sources[0].emitOpen();
  browser.sources[0].emitRefusal("task_archived");

  assert.deepEqual(await opening, { ok: false, absence: "archived" });
  assert.equal(session.phase, "absent");
  assert.equal(session.absence, "archived");
  assert.equal(session.state, TASK_TRANSPORT_STATE.IDLE);
  assert.deepEqual(absences, ["archived"]);

  session.suspend();
  assert.equal(session.phase, "absent");
  assert.deepEqual(await session.recover(), { ok: true, skipped: true });
  assert.equal(browser.sources.length, 1);

  session.open("thread-a");
  assert.equal(session.phase, "waiting-bootstrap");
  assert.equal(session.absence, null);
  assert.equal(browser.sources.length, 2);
  session.deactivate();
});

test("a streaming conversation becomes absent and takes the newer reason", async () => {
  const browser = installBrowserHarness();
  const absences = [];
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    onSubjectAbsent: (absence) => absences.push(absence),
  });

  session.open("thread-a");
  browser.sources[0].emitOpen();
  browser.sources[0].emit("task-sync", syncMessage("thread-a", 1));
  await nextTask();
  assert.equal(session.phase, "streaming");

  browser.sources[0].emitRefusal("task_archived");
  session.subjectGone("thread-b", "not-found");
  session.subjectGone("thread-a", "archived");
  session.subjectGone("thread-a", "not-found");

  assert.equal(session.phase, "absent");
  assert.equal(session.absence, "not-found");
  assert.deepEqual(absences, ["archived", "archived", "not-found"]);
  session.deactivate();
  assert.equal(session.phase, "inactive");
  assert.equal(session.absence, null);
});

test("a REST fallback that finds the Task archived ends absent, not unavailable", async () => {
  installBrowserHarness();
  const absences = [];
  const session = new TaskDetailSession({
    loadDetail: async () => {
      throw refusal("task_archived");
    },
    onSubjectAbsent: (absence) => absences.push(absence),
  });

  const outcome = await session.open("thread-a");

  assert.deepEqual(outcome, { ok: false, absence: "archived" });
  assert.equal(session.phase, "absent");
  assert.equal(session.state, TASK_TRANSPORT_STATE.IDLE);
  assert.deepEqual(absences, ["archived"]);
  session.deactivate();
});

test("another request's word that the Task is gone stops an unavailable conversation", async () => {
  const browser = installBrowserHarness();
  const states = [];
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    retryDelaysMs: [],
    loadDetail: async (threadId) => detail(threadId, 2),
    onFallbackDetail: () => true,
    onStateChange: (state) => states.push(state),
  });

  const opening = session.open("thread-a");
  browser.sources[0].emitError({ closed: true });
  assert.equal((await opening).fallback, true);
  assert.equal(session.state, TASK_TRANSPORT_STATE.UNAVAILABLE);

  session.subjectGone("thread-a", "not-found");

  assert.equal(session.phase, "absent");
  assert.equal(session.absence, "not-found");
  assert.equal(session.state, TASK_TRANSPORT_STATE.IDLE);
  assert.equal(states.at(-1), TASK_TRANSPORT_STATE.IDLE);
  session.deactivate();
});

test("a hidden conversation hears its Task is gone and keeps that on return", async () => {
  const browser = installBrowserHarness();
  const session = new TaskDetailSession({ subscribe: browser.subscribe });

  session.open("thread-a");
  browser.sources[0].emitOpen();
  browser.sources[0].emit("task-sync", syncMessage("thread-a", 1));
  await nextTask();
  session.suspend();
  assert.equal(session.phase, "inactive");

  session.subjectGone("thread-a", "archived");

  assert.equal(session.phase, "absent");
  assert.deepEqual(await session.recover(), { ok: true, skipped: true });
  assert.equal(browser.sources.length, 1);
  session.deactivate();
});

test("a conversation still loading its history becomes absent when its Task is archived", async () => {
  const browser = installBrowserHarness();
  const session = new TaskDetailSession({ subscribe: browser.subscribe });

  const opening = session.open("thread-a");
  browser.sources[0].emitOpen();
  browser.sources[0].emit(
    "task-sync",
    syncMessage("thread-a", 1, { readable: false }),
  );
  assert.equal(session.phase, "waiting-readable");

  browser.sources[0].emitRefusal("task_archived");

  assert.deepEqual(await opening, { ok: false, absence: "archived" });
  assert.equal(session.phase, "absent");
  session.deactivate();
});

// Drives a fresh session on thread-a into one phase.
async function sessionIn(phase) {
  const browser = installBrowserHarness();
  const fallback = deferred();
  const session = new TaskDetailSession({
    subscribe: browser.subscribe,
    retryDelaysMs: [],
    loadDetail: () => fallback.promise,
    onFallbackDetail: () => true,
  });
  const opening = session.open("thread-a");
  if (phase === "waiting-readable" || phase === "streaming") {
    browser.sources[0].emitOpen();
    browser.sources[0].emit(
      "task-sync",
      syncMessage("thread-a", 1, { readable: phase === "streaming" }),
    );
  } else if (phase === "rest-fallback" || phase === "unavailable") {
    browser.sources[0].emitError({ closed: true });
    if (phase === "unavailable") {
      fallback.resolve(detail("thread-a", 1));
      await opening;
    }
  }
  assert.equal(session.phase, phase);
  return { browser, session };
}

test("hiding stops the conversation and recovery starts it again from every phase but absent", async () => {
  for (const phase of [
    "waiting-bootstrap",
    "waiting-readable",
    "streaming",
    "rest-fallback",
    "unavailable",
  ]) {
    const { browser, session } = await sessionIn(phase);
    session.suspend();
    assert.equal(session.phase, "inactive", `${phase} hides`);
    const sources = browser.sources.length;
    void session.recover();
    assert.equal(session.phase, "waiting-bootstrap", `${phase} recovers`);
    assert.equal(browser.sources.length, sources + 1);
    session.deactivate();
  }
  for (const phase of [
    "waiting-bootstrap",
    "waiting-readable",
    "streaming",
    "rest-fallback",
    "unavailable",
  ]) {
    const { session } = await sessionIn(phase);
    void session.recover();
    assert.equal(session.phase, "waiting-bootstrap", `${phase} recovers while shown`);
    session.deactivate();
  }
});
