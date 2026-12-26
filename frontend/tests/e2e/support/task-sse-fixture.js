import { expect } from "@playwright/test";

const DEFAULT_EVENT_SOURCE_REGISTRY_KEY = "__caffoldMockEventSources";

export function installTaskSseControllerInBrowser() {
  if (window.__caffoldTaskSse?.fixtureProtocol === "live-gateway-v1") {
    return;
  }
  const defaultRegistry = (window.__caffoldMockEventSources ??= []);
  const physicalRegistry = (window.__caffoldMockLiveEventSources ??= []);
  const connections = new Map();
  const pendingDetailBootstraps = new Map();
  let connectionSequence = 0;
  // Physical connections still to be created that never send their greeting,
  // like a request stuck on a connection the network dropped.
  let silentConnections = 0;
  // While set, every new physical connection fails before its greeting, like a
  // server that refuses connections.
  let refusingConnections = false;
  // Channels whose opening waits for the test, like an opening queued behind a
  // large message on a slow link.
  const heldChannels = new Set();

  const detailTaskId = (detail) =>
    detail?.taskId ?? detail?.task?.taskId ?? detail?.task?.id ?? "";

  const detailSource = (taskId) =>
    [...defaultRegistry].reverse().find((source) =>
      source.channel === "task-detail" &&
      source.context === taskId &&
      source.readyState !== 2
    );

  const publishDetailBootstrap = (source, detail) => {
    if (source.readyState !== 1) {
      source.emitOpen();
    }
    source.emit("task-sync", {
      taskId: detailTaskId(detail),
      revision: detail.revision,
      detail,
      reason: "stream-bootstrap",
    });
  };

  const nativeEmit = (source, type, payload = null) => {
    nativeEmitData(source, type, payload === null ? null : JSON.stringify(payload));
  };

  const nativeEmitData = (source, type, data) => {
    // A connection that stopped delivering still looks open but passes nothing
    // on, while subscription requests keep succeeding.
    if (source.undelivering && type !== "error") {
      return;
    }
    const registered = source.listeners?.get(type);
    const listeners = typeof registered === "function"
      ? [registered]
      : registered ?? [];
    for (const listener of listeners) {
      listener(data === null ? {} : { data });
    }
  };

  const openSoon = (virtual) => {
    if (!heldChannels.has(virtual.channel)) {
      queueMicrotask(() => virtual.emitOpen());
    }
  };

  const identify = (source) => {
    if (source.silent || source.connectionId || source.readyState === 2) {
      return;
    }
    source.connectionId = `mock-live-${++connectionSequence}`;
    source.controlRevision = 0;
    connections.set(source.connectionId, source);
    nativeEmit(source, "gateway-ready", {
      connectionId: source.connectionId,
    });
  };

  const openPhysical = (source) => {
    if (source.silent || source.readyState === 2) {
      return;
    }
    if (source.readyState !== 1) {
      source.readyState = 1;
      nativeEmit(source, "open");
    }
    identify(source);
  };

  const emitEnvelope = (virtual, type, payload) => {
    if (virtual.readyState === 2 || virtual.physical.readyState === 2) {
      return;
    }
    nativeEmit(virtual.physical, "live-update", {
      channel: virtual.channel,
      ...(virtual.subscriptionId
        ? { subscriptionId: virtual.subscriptionId }
        : {}),
      generation: virtual.generation,
      type,
      ...(payload === undefined ? {} : { payload }),
    });
  };

  const createVirtual = (physical, descriptor) => {
    const virtual = {
      physical,
      channel: descriptor.channel,
      context: descriptor.context,
      subscriptionId: descriptor.subscriptionId ?? "",
      generation: descriptor.generation,
      openedConnectionId: "",
      url: descriptor.url,
      readyState: 0,
      closed: false,

      emit(type, payload) {
        emitEnvelope(this, type, payload);
      },

      // A message as the server sends a large one: `live-update-part` data,
      // each a header line and a piece of the message, for the test to
      // deliver one at a time through emitPart.
      parts(type, payload, count) {
        const text = JSON.stringify({
          channel: this.channel,
          ...(this.subscriptionId ? { subscriptionId: this.subscriptionId } : {}),
          generation: this.generation,
          type,
          payload,
        });
        const size = Math.ceil(text.length / count);
        return Array.from({ length: count }, (_, index) => {
          const header = JSON.stringify({
            channel: this.channel,
            ...(this.subscriptionId ? { subscriptionId: this.subscriptionId } : {}),
            generation: this.generation,
            index,
            count,
          });
          return `${header}\n${text.slice(index * size, (index + 1) * size)}`;
        });
      },

      emitPart(data) {
        if (this.readyState !== 2 && this.physical.readyState !== 2) {
          nativeEmitData(this.physical, "live-update-part", data);
        }
      },

      emitOpen() {
        if (this.readyState === 2) {
          return;
        }
        openPhysical(this.physical);
        if (
          this.physical.connectionId &&
          this.openedConnectionId === this.physical.connectionId
        ) {
          return;
        }
        this.openedConnectionId = this.physical.connectionId;
        this.readyState = 1;
        emitEnvelope(this, "channel-open");
      },

      emitError({ closed = false } = {}) {
        for (const virtual of this.physical.virtuals.values()) {
          if (virtual.readyState !== 2) {
            virtual.readyState = 0;
          }
        }
        this.physical.readyState = closed ? 2 : 0;
        if (this.physical.connectionId) {
          connections.delete(this.physical.connectionId);
          this.physical.connectionId = "";
        }
        nativeEmit(this.physical, "error");
      },

      emitChannelError({
        closed = true,
        code = "",
        message = "Live updates are unavailable.",
      } = {}) {
        emitEnvelope(this, "channel-error", {
          ...(code ? { code } : {}),
          message,
        });
        if (closed) {
          this.readyState = 2;
          this.closed = true;
        }
      },

      close() {
        this.closed = true;
        this.readyState = 2;
      },
    };

    for (const registry of physical.registries ?? [defaultRegistry]) {
      if (!registry.includes(virtual)) {
        registry.push(virtual);
      }
    }
    return virtual;
  };

  const replaceVirtual = (physical, key, descriptor) => {
    const current = physical.virtuals.get(key);
    if (
      current?.generation === descriptor.generation &&
      current?.context === descriptor.context
    ) {
      return current;
    }
    current?.close();
    const virtual = createVirtual(physical, descriptor);
    physical.virtuals.set(key, virtual);

    if (
      physical.sourceKey &&
      (descriptor.channel === "task-list" || physical.detailTarget)
    ) {
      window[physical.sourceKey] = virtual;
    }
    if (descriptor.channel === "task-list") {
      window.__taskListSource = virtual;
    } else if (descriptor.channel === "bot-list") {
      window.__botListSource = virtual;
    } else if (descriptor.channel === "bot-task-list") {
      window.__botTaskListSource = virtual;
    } else if (descriptor.channel === "workspace-board") {
      window.__botBoardSource = virtual;
    } else if (descriptor.channel === "workspace-schedule-list") {
      window.__botScheduleListSource = virtual;
    } else if (descriptor.channel === "voice-chat") {
      window.__voiceSource = virtual;
    } else if (descriptor.channel === "schedule-calendar") {
      window.__scheduleCalendarSource = virtual;
    } else if (descriptor.channel === "task-detail") {
      window.__taskDetailSource = virtual;
    }
    return virtual;
  };

  const removeMissingVirtuals = (physical, desiredKeys) => {
    for (const [key, virtual] of physical.virtuals) {
      if (!desiredKeys.has(key)) {
        virtual.close();
        physical.virtuals.delete(key);
      }
    }
  };

  const applySubscriptions = (physical, subscriptions) => {
    physical.subscriptions = subscriptions;
    const desiredKeys = new Set();

    if (subscriptions.taskList) {
      desiredKeys.add("task-list");
      const virtual = replaceVirtual(physical, "task-list", {
        channel: "task-list",
        context: "task-list",
        generation: subscriptions.taskList.generation,
        url: "/api/tasks/stream",
      });
      if (physical.autoOpen || physical.readyState === 1) {
        openSoon(virtual);
      }
    }

    if (subscriptions.botList) {
      desiredKeys.add("bot-list");
      const virtual = replaceVirtual(physical, "bot-list", {
        channel: "bot-list",
        context: "bot-list",
        generation: subscriptions.botList.generation,
        url: "/api/bots/stream",
      });
      if (physical.autoOpen || physical.readyState === 1) {
        openSoon(virtual);
      }
    }

    if (subscriptions.botTaskList) {
      const { botId, generation } = subscriptions.botTaskList;
      desiredKeys.add("bot-task-list");
      const virtual = replaceVirtual(physical, "bot-task-list", {
        channel: "bot-task-list",
        context: botId,
        generation,
        url: `/api/bots/${encodeURIComponent(botId)}/tasks/stream`,
      });
      if (physical.autoOpen || physical.readyState === 1) {
        openSoon(virtual);
      }
    }

    if (subscriptions.workspaceBoard) {
      const { workspaceId, generation } = subscriptions.workspaceBoard;
      desiredKeys.add("workspace-board");
      const virtual = replaceVirtual(physical, "workspace-board", {
        channel: "workspace-board",
        context: workspaceId,
        generation,
        url: `/api/workspaces/${encodeURIComponent(workspaceId)}/board/stream`,
      });
      if (physical.autoOpen || physical.readyState === 1) {
        openSoon(virtual);
      }
    }

    if (subscriptions.workspaceScheduleList) {
      const { workspaceId, generation } = subscriptions.workspaceScheduleList;
      desiredKeys.add("workspace-schedule-list");
      const virtual = replaceVirtual(physical, "workspace-schedule-list", {
        channel: "workspace-schedule-list",
        context: workspaceId,
        generation,
        url: `/api/workspaces/${encodeURIComponent(workspaceId)}/schedules/stream`,
      });
      if (physical.autoOpen || physical.readyState === 1) {
        openSoon(virtual);
      }
    }

    if (subscriptions.voiceChat) {
      desiredKeys.add("voice-chat");
      const virtual = replaceVirtual(physical, "voice-chat", {
        channel: "voice-chat",
        context: subscriptions.voiceChat.callId ?? "",
        generation: subscriptions.voiceChat.generation,
        url: "/api/calls/stream",
      });
      if (physical.autoOpen || physical.readyState === 1) openSoon(virtual);
    }

    if (subscriptions.scheduleCalendar) {
      desiredKeys.add("schedule-calendar");
      const virtual = replaceVirtual(physical, "schedule-calendar", {
        channel: "schedule-calendar",
        context: "schedule-calendar",
        generation: subscriptions.scheduleCalendar.generation,
        url: "/api/schedule-calendar/stream",
      });
      if (physical.autoOpen || physical.readyState === 1) {
        openSoon(virtual);
      }
    }

    if (subscriptions.taskDetail) {
      const taskId = subscriptions.taskDetail.taskId;
      desiredKeys.add("task-detail");
      const previous = physical.virtuals.get("task-detail");
      const virtual = replaceVirtual(physical, "task-detail", {
        channel: "task-detail",
        context: taskId,
        generation: subscriptions.taskDetail.generation,
        url: `/api/tasks/${encodeURIComponent(taskId)}/stream`,
      });
      if (
        virtual !== previous &&
        physical.detailAvailabilityKey &&
        window[physical.detailAvailabilityKey] !== true
      ) {
        queueMicrotask(() => virtual.emitChannelError({ closed: true }));
      } else if (virtual !== previous && physical.bootstrapFunctionKey) {
        queueMicrotask(async () => {
          const bootstrap = await window[physical.bootstrapFunctionKey]?.(
            taskId,
          );
          if (!bootstrap || virtual.readyState === 2) {
            return;
          }
          virtual.emitOpen();
          virtual.emit("task-sync", {
            taskId: detailTaskId(bootstrap),
            revision: bootstrap.revision,
            detail: bootstrap,
            reason: "stream-bootstrap",
          });
        });
      } else if (physical.autoOpen || physical.readyState === 1) {
        openSoon(virtual);
      }

      const pendingBootstrap = pendingDetailBootstraps.get(taskId);
      if (pendingBootstrap) {
        pendingDetailBootstraps.delete(taskId);
        queueMicrotask(() => {
          if (virtual.readyState !== 2) {
            publishDetailBootstrap(virtual, pendingBootstrap);
          }
        });
      }
    }

    for (const watch of subscriptions.watches ?? []) {
      const key = `watch:${watch.subscriptionId}`;
      desiredKeys.add(key);
      const virtual = replaceVirtual(physical, key, {
        channel: "watch",
        context: watch.path ?? "",
        subscriptionId: watch.subscriptionId,
        generation: watch.generation,
        url: `/api/watch?path=${encodeURIComponent(watch.path ?? "")}`,
      });
      if (physical.autoOpen || physical.readyState === 1) {
        openSoon(virtual);
      }
    }

    removeMissingVirtuals(physical, desiredKeys);
  };

  const controller = {
    fixtureProtocol: "live-gateway-v1",

    open(source) {
      source.emitOpen?.();
    },

    source: detailSource,
    taskId: detailTaskId,

    bootstrap(detail) {
      const taskId = detailTaskId(detail);
      const source = detailSource(taskId);
      if (!source) {
        pendingDetailBootstraps.set(taskId, detail);
        return null;
      }
      pendingDetailBootstraps.delete(taskId);
      publishDetailBootstrap(source, detail);
      return source;
    },

    identify,
    nativeEmit,
    applySubscriptions,

    silenceNextConnection() {
      silentConnections += 1;
    },

    refuseConnections(refused = true) {
      refusingConnections = refused;
    },

    holdChannelOpens(channel) {
      heldChannels.add(channel);
    },

    releaseChannelOpens(channel) {
      heldChannels.delete(channel);
      for (const source of defaultRegistry) {
        if (source.channel === channel && source.readyState === 0) {
          source.emitOpen();
        }
      }
    },

    stopDelivering() {
      for (const source of physicalRegistry) {
        if (source.readyState !== 2) {
          source.undelivering = true;
        }
      }
    },

    forget(source) {
      if (source.connectionId) {
        connections.delete(source.connectionId);
        source.connectionId = "";
      }
    },

    registerPhysical(source) {
      source.virtuals ??= new Map();
      source.customRegistry ??= defaultRegistry;
      const registries = new Set([defaultRegistry]);
      if (source.customRegistry) {
        registries.add(source.customRegistry);
      } else {
        for (const key of Object.keys(window)) {
          try {
            const candidate = window[key];
            if (Array.isArray(candidate) && candidate.includes(source)) {
              registries.add(candidate);
            }
          } catch {
            // Window-owned accessors are outside this fixture's registry surface.
          }
        }
      }
      source.registries = registries;

      if (silentConnections > 0) {
        silentConnections -= 1;
        source.silent = true;
      }
      if (!physicalRegistry.includes(source)) {
        physicalRegistry.push(source);
      }
      if (refusingConnections) {
        queueMicrotask(() => {
          source.readyState = 2;
          nativeEmit(source, "error");
        });
        return;
      }
      queueMicrotask(() => identify(source));
    },
  };

  window.__caffoldTaskSse = controller;
  window.__caffoldRegisterTaskSseSource = (source) =>
    controller.registerPhysical(source);

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(
      input instanceof URL
        ? input.href
        : typeof input === "string"
          ? input
          : input.url,
      window.location.href,
    );
    const match = url.pathname.match(
      /^\/api\/live\/([^/]+)\/subscriptions$/,
    );
    if (`${init.method ?? "GET"}`.toUpperCase() === "PUT" && match) {
      const connectionId = decodeURIComponent(match[1]);
      if (!connectionId.startsWith("mock-live-")) {
        return originalFetch(input, init);
      }
      const physical = connections.get(connectionId);
      if (!physical || physical.readyState === 2) {
        return new Response(
          JSON.stringify({ code: "live_session_not_found" }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }
      const subscriptions = JSON.parse(`${init.body ?? "{}"}`);
      // Like the gateway, ignore a snapshot whose revision is not newer than
      // the last one this connection applied.
      if (subscriptions.controlRevision > physical.controlRevision) {
        physical.controlRevision = subscriptions.controlRevision;
        applySubscriptions(physical, subscriptions);
      }
      return new Response(null, { status: 204 });
    }
    return originalFetch(input, init);
  };
}

export function installEventSourceMockInBrowser({
  registryKey = null,
  sourceKey = null,
  autoOpen = false,
  bootstrapFunctionKey = null,
  detailAvailabilityKey = null,
} = {}) {
  const controller = window.__caffoldTaskSse;
  if (!controller) {
    throw new Error(
      "Task SSE controller must be installed before its EventSource mock",
    );
  }
  const defaultRegistry = window.__caffoldMockEventSources;
  const customRegistry =
    registryKey && registryKey !== "__caffoldMockEventSources"
      ? (window[registryKey] = [])
      : defaultRegistry;

  window.EventSource = class MockEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.readyState = 0;
      this.closed = false;
      this.connectionId = "";
      this.virtuals = new Map();
      this.customRegistry = customRegistry;
      this.sourceKey = sourceKey;
      this.autoOpen = autoOpen;
      this.bootstrapFunctionKey = bootstrapFunctionKey;
      this.detailAvailabilityKey = detailAvailabilityKey;
      this.detailTarget = Boolean(
        bootstrapFunctionKey || detailAvailabilityKey,
      );
      controller.registerPhysical(this);
      if (autoOpen) {
        queueMicrotask(() => this.emitOpen());
      }
    }

    addEventListener(type, listener) {
      const listeners = this.listeners.get(type) ?? [];
      listeners.push(listener);
      this.listeners.set(type, listeners);
    }

    emit(type, payload) {
      controller.nativeEmit(this, type, payload);
    }

    emitOpen() {
      if (this.readyState === 2 || this.silent) {
        return;
      }
      this.readyState = 1;
      controller.nativeEmit(this, "open");
      controller.identify(this);
    }

    emitError({ closed = false } = {}) {
      for (const virtual of this.virtuals.values()) {
        if (virtual.readyState !== 2) {
          virtual.readyState = 0;
        }
      }
      this.readyState = closed ? 2 : 0;
      controller.forget(this);
      controller.nativeEmit(this, "error");
    }

    close() {
      this.closed = true;
      this.readyState = 2;
      for (const virtual of this.virtuals.values()) {
        virtual.close();
      }
    }
  };
}

export async function installEventSourceMock(page, options = {}) {
  await page.addInitScript(installTaskSseControllerInBrowser);
  await page.addInitScript(installEventSourceMockInBrowser, options);
}

export function activeLiveUpdateChannels(page, {
  registryKey = DEFAULT_EVENT_SOURCE_REGISTRY_KEY,
} = {}) {
  return page.evaluate((key) =>
    (window[key] ?? [])
      .filter((source) => source.readyState !== 2)
      .map((source) => source.channel)
      .sort(),
  registryKey);
}

export function activeWatchSubscriptionId(page, {
  registryKey = DEFAULT_EVENT_SOURCE_REGISTRY_KEY,
} = {}) {
  return page.evaluate((key) => {
    const sources = (window[key] ?? []).filter(
      (source) => source.channel === "watch" && source.readyState !== 2,
    );
    return sources.length === 1 ? sources[0].subscriptionId ?? null : null;
  }, registryKey);
}

export function isWatchSubscriptionClosed(page, subscriptionId, {
  registryKey = DEFAULT_EVENT_SOURCE_REGISTRY_KEY,
} = {}) {
  return page.evaluate(({ key, id }) => {
    const source = (window[key] ?? []).find(
      (candidate) =>
        candidate.channel === "watch" && candidate.subscriptionId === id,
    );
    return source ? source.readyState === 2 : null;
  }, { key: registryKey, id: subscriptionId });
}

export async function emitTaskDetailBootstrap(page, detail) {
  const taskId = detail.taskId ?? detail.task?.taskId ?? detail.task?.id;
  await expect
    .poll(() =>
      page.evaluate(
        (requestedTaskId) =>
          Boolean(window.__caffoldTaskSse?.source(requestedTaskId)),
        taskId,
      ),
    )
    .toBe(true);

  await page.evaluate((bootstrapDetail) => {
    window.__caffoldTaskSse.bootstrap(bootstrapDetail);
  }, detail);
}

// The gateway's refusal of a Task's open detail channel, with the code the
// server sends when the Task is archived or Caffold cannot find it.
export async function refuseTaskDetail(page, taskId, code) {
  await expect
    .poll(() =>
      page.evaluate(
        (requestedTaskId) =>
          Boolean(window.__caffoldTaskSse?.source(requestedTaskId)),
        taskId,
      ),
    )
    .toBe(true);
  await page.evaluate(({ requestedTaskId, refusal }) => {
    const source = window.__caffoldTaskSse.source(requestedTaskId);
    source.emitOpen();
    source.emitChannelError({ code: refusal, message: refusal });
  }, { requestedTaskId: taskId, refusal: code });
}

// The page only starts `open()`. Chromium can lose a promise an evaluate
// awaits ("Promise was collected", which Playwright reports as a destroyed
// execution context), so Node polls for how the opening ended.
export async function openTaskWithBootstrap(tasksPage, detail) {
  const taskDetail = tasksPage.locator("caffold-task-detail");
  await taskDetail.evaluate((element, bootstrapDetail) => {
    const taskId =
      bootstrapDetail.taskId ??
      bootstrapDetail.task?.taskId ??
      bootstrapDetail.task?.id;
    element.testOpenOutcome = "pending";
    element.open(taskId).then(
      () => {
        element.testOpenOutcome = "opened";
      },
      (error) => {
        element.testOpenOutcome = `failed: ${error}`;
      },
    );
    setTimeout(() => window.__caffoldTaskSse.bootstrap(bootstrapDetail));
  }, detail);

  const outcome = () =>
    taskDetail.evaluate((element) => element.testOpenOutcome);
  await expect.poll(outcome).not.toBe("pending");
  expect(await outcome()).toBe("opened");
}
