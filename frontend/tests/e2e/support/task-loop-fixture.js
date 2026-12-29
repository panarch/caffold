import { expect } from "@playwright/test";
import {
  activeTaskProjection,
  canonicalTaskState,
  createdTaskResponse,
  installEventSourceMock,
  mockAgentModels,
} from "./task-fixtures.js";

export async function installTaskLoopFixture(
  page,
  {
    completedAssistantResponse: completedAssistantResponseOverride,
    contextPath = "src",
    deferInitialPrompt = false,
    fileLinks = [],
    holdCreateResponse = false,
    rejectCreateResponse = false,
    taskId = "thread_12345678",
  } = {},
) {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        register: () => Promise.resolve(),
      },
    });
  });
  await installEventSourceMock(page, {
    autoOpen: true,
    bootstrapFunctionKey: "__caffoldTaskDetailBootstrap",
  });

  await mockAgentModels(page);

  const now = 1_767_000_000_000;
  let task = null;
  let taskSettings = null;
  let events = [];
  let createTaskRequests = 0;
  let initialPromptRequests = 0;
  let initialPromptBody = null;
  let followUpRequests = 0;
  const uploads = [];
  const discardedUploads = [];

  // What an agent's history shows for an uploaded picture: its own bytes.
  const uploadedPicture = (path) => {
    const upload = uploads.find((candidate) => candidate.path === path);
    expect(upload, `${path} was uploaded before the prompt named it`).toBeTruthy();
    return `data:image/png;base64,${upload.bytes.toString("base64")}`;
  };

  let taskDetailReadRequests = 0;
  let approvalRequests = 0;
  let omitCompletedCommandFromDetail = false;

  let resolveCreateRequest;
  let releaseCreateResponse;
  let resolveInitialPromptRequest;
  let releaseInitialPromptResponse;
  let resolveInitialPromptHandled;
  let resolveFollowUpRequest;
  let releaseFollowUpResponse;
  let resolveCanonicalFollowUpRequest;
  let releaseCanonicalFollowUpResponse;
  const createRequested = new Promise((resolve) => {
    resolveCreateRequest = resolve;
  });
  const createResponseReleased = new Promise((resolve) => {
    releaseCreateResponse = resolve;
  });
  const initialPromptRequested = new Promise((resolve) => {
    resolveInitialPromptRequest = resolve;
  });
  const initialPromptResponseReleased = new Promise((resolve) => {
    releaseInitialPromptResponse = resolve;
  });
  const initialPromptHandled = new Promise((resolve) => {
    resolveInitialPromptHandled = resolve;
  });
  const followUpRequested = new Promise((resolve) => {
    resolveFollowUpRequest = resolve;
  });
  const followUpResponseReleased = new Promise((resolve) => {
    releaseFollowUpResponse = resolve;
  });
  const canonicalFollowUpRequested = new Promise((resolve) => {
    resolveCanonicalFollowUpRequest = resolve;
  });
  const canonicalFollowUpResponseReleased = new Promise((resolve) => {
    releaseCanonicalFollowUpResponse = resolve;
  });

  const completedAssistantResponse = completedAssistantResponseOverride ?? [
    "## Review ready",
    "",
    "The planner changes are **ready** to review. Open `Diff` next.",
    "",
    "- Verified planner behavior",
    "- Confirmed fixture coverage",
    "",
    "```text",
    "cargo test",
    "```",
    "",
    "한국어와 English가 함께 있는 결과입니다. [Planner notes](https://example.com/planner)",
    "",
    "| Check | Result |",
    "| --- | --- |",
    "| Planner | Pass |",
    "",
    `Long token: ${"planner".repeat(24)}`,
    "",
    "Malformed **marker stays readable.",
    "",
    ...Array.from(
      { length: 36 },
      (_, index) =>
        `Review note ${index + 1}: verified planner behavior and fixture coverage.`,
    ),
  ].join("\n");

  const eventRecord = (id, type, summary, payload = null, offset = 0) => ({
    id,
    taskId,
    type,
    summary,
    payload,
    position: { anchorMs: now + offset, index: 0 },
  });

  const detailResponse = (overrides = {}) => {
    const responseEvents = overrides.events ?? events;
    const eventIds = new Set(responseEvents.map((event) => event.id));
    return {
      taskId,
      ...taskSettings,
      syncState: "ready",
      revision: overrides.revision ?? 1,
      eventRevision:
        overrides.eventRevision ?? overrides.revision ?? 1,
      task: overrides.task ?? task,
      events: responseEvents,
      fileLinks: (overrides.fileLinks ?? fileLinks).filter((link) =>
        eventIds.has(link.eventId),
      ),
      eventsPage: { nextCursor: null, ...(overrides.eventsPage ?? {}) },
      eventsRange:
        overrides.eventsRange === undefined
          ? { from: null, to: null }
          : overrides.eventsRange,
      pendingApprovals: [],
    };
  };

  await page.exposeFunction("__caffoldTaskDetailBootstrap", (requestedTaskId) => {
    if (!task || requestedTaskId !== taskId) {
      return null;
    }
    return detailResponse({
      events: omitCompletedCommandFromDetail
        ? events.filter((event) => event.type !== "command_execution")
        : events,
    });
  });

  const updateTask = (updates) => {
    task = {
      ...task,
      ...updates,
      updatedMs: now + events.length + 1,
      lastEventSummary: updates.lastEventSummary ?? task.lastEventSummary,
    };
  };

  await page.route(/\/api\/github\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        repository: { rootPath: contextPath, branch: "main", dirty: false },
        github: null,
        ghAvailable: true,
        authenticated: true,
        issuesAvailable: false,
        pullsAvailable: false,
        message: "No GitHub remote detected",
      }),
    }),
  );
  await page.route(/\/api\/task-image(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get("path")).toBe("/tmp/planner-layout.png");
    return route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    });
  });

  await page.route("**/api/tasks**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const segments = url.pathname.split("/").filter(Boolean);
    const method = request.method();

    if (segments[2] === taskId && segments[3] === "uploads") {
      const folder = decodeURIComponent(segments[4]);
      if (method === "DELETE") {
        discardedUploads.push(folder);
        return route.fulfill({ status: 204 });
      }

      expect(method).toBe("PUT");
      const path = `.caffold/uploads/${folder}/${decodeURIComponent(segments[5])}`;
      uploads.push({ path, bytes: request.postDataBuffer() });
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ path }),
      });
    }

    if (segments.length === 2 && method === "GET") {
      expect(url.searchParams.get("cwd")).toBeNull();
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(activeTaskProjection(task ? [task] : [])),
      });
    }

    if (segments.length === 2 && method === "POST") {
      createTaskRequests += 1;
      const body = request.postDataJSON();
      expect(body.cwd ?? ".").toBe(contextPath);
      expect(body.titleSource).toBe("Inspect the planner changes");
      expect(body.model).toBe("gpt-5.6-sol");
      expect(body.effort).toBe("xhigh");
      expect(body).not.toHaveProperty("prompt");
      expect(body).not.toHaveProperty("images");

      taskSettings = {
        provider: body.provider ?? "codex",
        model: body.model,
        reasoningEffort: body.effort,
        speed: body.speed ?? "default",
        permissionMode: body.permissionMode,
      };

      const createdTask = {
        id: taskId,
        taskId,
        title: "Inspect the planner changes",
        preview: "Inspect the planner changes",
        cwd: contextPath,
        cwdPath: contextPath,
        relativeCwd: "",
        worktree: {
          rootPath: contextPath,
          branch: "main",
          headSha: "0123456789abcdef0123456789abcdef01234567",
          relativeCwd: "",
          linked: false,
        },
        createdMs: now,
        updatedMs: now + 4,
        recencyMs: now + 4,
      };
      // Creation commits exactly the empty Task. The retained browser input is
      // submitted separately through the prompt route below.
      task = {
        ...createdTask,
        ...canonicalTaskState("idle"),
        lastEventSummary: null,
      };

      const created = createdTaskResponse(detailResponse({ events: [] }), {
        section: {
          id: "fixture-section-created-task",
          name: contextPath,
          repository: true,
        },
      });
      resolveCreateRequest();
      if (holdCreateResponse) {
        await createResponseReleased;
      }
      if (rejectCreateResponse) {
        return route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({ error: "Task creation failed" }),
        });
      }
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(created),
      });
    }

    if (segments.length === 3 && segments[2] === taskId && method === "GET") {
      taskDetailReadRequests += 1;
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          detailResponse({
            events: omitCompletedCommandFromDetail
              ? events.filter((event) => event.type !== "command_execution")
              : events,
          }),
        ),
      });
    }

    if (
      segments.length === 4 &&
      segments[2] === taskId &&
      segments[3] === "prompts" &&
      method === "POST"
    ) {
      const body = request.postDataJSON();
      const [words] = body.prompt.split("\n\nAttached files:\n");
      if (words === "Inspect the planner changes") {
        initialPromptRequests += 1;
        initialPromptBody = body;
        expect(body.model).toBe("gpt-5.6-sol");
        expect(body.effort).toBe("xhigh");
        expect(body.activeTurnId).toBeNull();
        expect(body.imagePaths).toHaveLength(1);
        expect(body.prompt).toBe(
          `${words}\n\nAttached files:\n- ${body.imagePaths[0]}`,
        );
        const picture = uploadedPicture(body.imagePaths[0]);

        resolveInitialPromptRequest();
        const outcome = deferInitialPrompt
          ? await initialPromptResponseReleased
          : "accept";
        if (outcome === "reject") {
          resolveInitialPromptHandled();
          return route.fulfill({
            status: 422,
            contentType: "application/json",
            body: JSON.stringify({ error: "Prompt request failed" }),
          });
        }

        task = {
          ...task,
          ...canonicalTaskState("active", {
            activeFlags: ["waitingOnApproval"],
            turnId: "turn_1",
            latestTurnStatus: "inProgress",
          }),
          lastEventSummary: "Command approval requested",
        };
        events = [
          eventRecord(
            "event_1",
            "prompt_sent",
            "Prompt sent",
            { prompt: body.prompt },
            1,
          ),
          eventRecord(
            "event_1_user",
            "user_message",
            "User prompt",
            {
              prompt: "",
              text: [
                "# Files mentioned by the user:",
                "",
                "## planner-layout.png: /tmp/planner-layout.png",
                "",
                "## My request for Codex:",
                body.prompt,
              ].join("\n"),
              turnId: "turn_1",
              itemId: "message_initial",
              content: [
                { type: "text", text: body.prompt },
                {
                  type: "image",
                  url: picture,
                  name: "planner-layout.png",
                },
                {
                  type: "localImage",
                  path: "/tmp/planner-layout.png",
                  name: "server-reference.png",
                },
              ],
            },
            2,
          ),
          eventRecord(
            "event_2",
            "thread_started",
            "Thread started",
            { taskId },
            3,
          ),
          eventRecord(
            "event_3",
            "turn_started",
            "Turn started",
            { turnId: "turn_1" },
            4,
          ),
          eventRecord(
            "event_4",
            "approval_requested",
            "Command approval requested",
            {
              approvalId: "approval_1",
              title: "Command approval requested",
              reason: "Run the test suite",
              command: "cargo test",
              cwd: "src",
              decisions: ["allow", "allowAlways", "deny", "denyAndStop"],
            },
            5,
          ),
        ];

        resolveInitialPromptHandled();
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            taskId,
            turnId: "turn_1",
            userMessageId: "message_initial",
            steered: false,
          }),
        });

        // The Task's stream may already have opened while the files went up;
        // it hears the accepted turn the way the server would tell it. A
        // stream that opens later reads the same events in its bootstrap.
        if (!deferInitialPrompt) {
          await emitToOpenDetailStream("task-sync", {
            taskId,
            revision: 1,
            reason: "canonical-sync",
            detail: detailResponse(),
          });
        }
        return;
      }

      followUpRequests += 1;
      if (body.prompt === "Prompt that fails") {
        return route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({ error: "Prompt request failed" }),
        });
      }
      if (body.prompt === "한글 버튼 제출") {
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            taskId,
            turnId: `turn_${followUpRequests}`,
            userMessageId: `message_${followUpRequests}`,
            steered: body.activeTurnId !== null,
          }),
        });
      }
      if (body.prompt === "Canonical sync unlocks composer") {
        resolveCanonicalFollowUpRequest();
        await canonicalFollowUpResponseReleased;
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            taskId,
            turnId: "turn_canonical_ack",
            userMessageId: "message_canonical_ack",
            steered: false,
          }),
        });
      }
      if (body.prompt === "Enter after canonical sync") {
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            taskId,
            turnId: "turn_after_canonical_ack",
            userMessageId: "message_after_canonical_ack",
            steered: false,
          }),
        });
      }

      expect(words).toBe("Please tighten the tests");
      expect(body.model).toBe("gpt-5.6-sol");
      expect(body.effort).toBe("ultra");
      expect(body.activeTurnId).toBeNull();
      expect(body.imagePaths).toHaveLength(1);
      expect(body.prompt).toBe(
        `${words}\n\nAttached files:\n- ${body.imagePaths[0]}`,
      );
      const followUpPicture = uploadedPicture(body.imagePaths[0]);
      resolveFollowUpRequest();
      await followUpResponseReleased;

      events = [
        ...events,
        eventRecord(
          "event_6",
          "prompt_sent",
          "Follow-up prompt sent",
          { prompt: body.prompt },
          13,
        ),
        eventRecord(
          "event_6_user",
          "user_message",
          "User prompt",
          {
            text: body.prompt,
            turnId: "turn_2",
            itemId: "message_6",
            content: [
              { type: "text", text: body.prompt },
              { type: "image", url: followUpPicture, name: "follow-up.png" },
            ],
          },
          14,
        ),
        eventRecord(
          "event_6_turn",
          "turn_started",
          "Turn started",
          { turnId: "turn_2" },
          15,
        ),
        eventRecord(
          "command_follow_up",
          "command_execution",
          "Command inProgress",
          {
            turnId: "turn_2",
            itemId: "command_follow_up",
            command: "cargo test --workspace",
            cwd: "src",
            status: "inProgress",
          },
          16,
        ),
      ];
      updateTask({
        ...canonicalTaskState("active", {
          turnId: "turn_2",
          latestTurnStatus: "inProgress",
        }),
        lastEventSummary: "Command inProgress",
      });
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          taskId,
          turnId: "turn_2",
          userMessageId: "message_6",
          steered: false,
        }),
      });
    }

    if (
      segments.length === 4 &&
      segments[2] === taskId &&
      segments[3] === "interrupt" &&
      method === "POST"
    ) {
      events = [
        ...events,
        eventRecord("event_7", "turn_interrupted", "Interrupt requested", null, 17),
      ];
      updateTask({
        ...canonicalTaskState("idle", { latestTurnStatus: "interrupted" }),
        lastEventSummary: "Interrupt requested",
      });
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(detailResponse()),
      });
    }

    if (
      segments.length === 5 &&
      segments[2] === taskId &&
      segments[3] === "approvals" &&
      segments[4] === "approval_1" &&
      method === "POST"
    ) {
      approvalRequests += 1;
      const body = request.postDataJSON();
      expect(body.decision).toBe("allow");

      events = [
        ...events,
        eventRecord(
          "event_5",
          "approval_resolved",
          "Approval resolved: accept",
          { approvalId: "approval_1", outcome: "allow", turnId: "turn_1" },
          5,
        ),
        eventRecord(
          "item-9",
          "assistant_message",
          "Assistant response",
          {
            phase: "progress",
            text: "I am checking the planner diff before the final answer.",
          },
          11,
        ),
        eventRecord(
          "event_8",
          "reasoning",
          "Reasoning summary",
          {
            summary: ["Checked the planner diff.", "Confirmed the fixture coverage path."],
          },
          8,
        ),
        eventRecord(
          "event_9",
          "plan",
          "Plan updated",
          {
            text: "1. Inspect planner behavior\n2. Run focused tests",
          },
          9,
        ),
        eventRecord(
          "event_9_command_live",
          "command_execution",
          "Command started",
          {
            turnId: "turn_1",
            itemId: "command_1",
            command: "cargo test",
            cwd: "src",
            status: "inProgress",
          },
          9,
        ),
        eventRecord(
          "event_9_command",
          "command_execution",
          "Command completed",
          {
            turnId: "turn_1",
            itemId: "command_1",
            command: "cargo test",
            cwd: "src",
            status: "completed",
            exitCode: 0,
            durationMs: 1_250,
            output:
              "test result: ok. 12 passed.\n" +
              Array.from(
                { length: 80 },
                (_, index) => `output line ${index + 1}: planner fixture completed`,
              ).join("\n") +
              "\n" +
              "command-output-with-an-intentionally-long-unbroken-token-".repeat(18),
          },
          9,
        ),
        eventRecord(
          "event_9_command_failed",
          "command_execution",
          "Command failed",
          {
            turnId: "turn_1",
            itemId: "command_2",
            command: "cargo test --package missing",
            cwd: "src",
            status: "failed",
            exitCode: 101,
            durationMs: 2_400,
            output: "error: package `missing` was not found",
          },
          9,
        ),
        eventRecord(
          "event_10",
          "file_change",
          "File changes: 2",
          {
            status: "completed",
            paths: ["src/planner.rs", "tests/planner.rs"],
          },
          10,
        ),
        eventRecord(
          "event_9_command_completed",
          "command_execution",
          "Command completed",
          {
            turnId: "turn_1",
            itemId: "command_1",
            command: "cargo test",
            cwd: "src",
            status: "completed",
          },
          9,
        ),
        eventRecord(
          "event_10_repeat",
          "file_change",
          "File changes: 1",
          {
            status: "completed",
            paths: ["src/lib.rs"],
          },
          10,
        ),
        eventRecord(
          "item-10",
          "assistant_message",
          "Assistant response",
          {
            turnId: "turn_1",
            itemId: "message_10",
            phase: "final",
            text: completedAssistantResponse,
          },
          11,
        ),
        eventRecord(
          "event_11_duplicate",
          "assistant_message",
          "Assistant response",
          {
            turnId: "turn_1",
            itemId: "message_10",
            phase: "final",
            text: completedAssistantResponse,
          },
          11,
        ),
        eventRecord(
          "event_12",
          "turn_completed",
          "Turn completed",
          { turnId: "turn_1", status: "completed" },
          12,
        ),
      ];
      updateTask({
        ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
        lastEventSummary: "Turn completed",
      });
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(detailResponse()),
      });
    }

    return route.fallback();
  });

  const emitToDetailStream = async (type, payload) => {
    await expect
      .poll(() =>
        page.evaluate(
          (streamUrl) =>
            window.__caffoldMockEventSources.filter(
              (candidate) =>
                candidate.url === streamUrl && candidate.readyState !== 2,
            ).length,
          `/api/tasks/${taskId}/stream`,
        ),
      )
      .toBeGreaterThan(0);
    await page.evaluate(
      ({ streamUrl, type, payload }) => {
        const source = window.__caffoldMockEventSources.find(
          (candidate) => candidate.url === streamUrl && candidate.readyState !== 2,
        );
        source.emit(type, payload);
      },
      { streamUrl: `/api/tasks/${taskId}/stream`, type, payload },
    );
  };

  // Best effort: a test may already have ended, and with it the page.
  const emitToOpenDetailStream = (type, payload) =>
    page.evaluate(
      ({ streamUrl, type, payload }) => {
        window.__caffoldMockEventSources
          .find((candidate) => candidate.url === streamUrl && candidate.readyState !== 2)
          ?.emit(type, payload);
      },
      { streamUrl: `/api/tasks/${taskId}/stream`, type, payload },
    ).catch(() => {});

  // Release the ordinary initial prompt response, then project the exact
  // accepted user item through the Task stream.
  const releaseInitialPrompt = async () => {
    releaseInitialPromptResponse("accept");
    await initialPromptHandled;
    await emitToDetailStream("task-sync", {
      taskId,
      revision: 2,
      reason: "canonical-sync",
      detail: detailResponse({ revision: 2 }),
    });
  };

  const rejectInitialPrompt = async () => {
    releaseInitialPromptResponse("reject");
    await initialPromptHandled;
  };

  const seedCompletedTask = async () => {
    await page.goto("/tasks");
    const image =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    await page.evaluate(
      async (contextPath) => {
        const created = await fetch("/api/tasks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            cwd: contextPath,
            titleSource: "Inspect the planner changes",
            model: "gpt-5.6-sol",
            effort: "xhigh",
            permissionMode: "approveForMe",
          }),
        });
        if (!created.ok) {
          throw new Error(`task seed failed: ${created.status}`);
        }
      },
      contextPath,
    );

    await page.evaluate(
      async ({ taskId, image }) => {
        const path = ".caffold/uploads/20270101-000000-seed/planner-layout.png";
        const uploaded = await fetch(
          `/api/tasks/${taskId}/uploads/20270101-000000-seed/planner-layout.png`,
          { method: "PUT", body: await (await fetch(image)).arrayBuffer() },
        );
        if (!uploaded.ok) {
          throw new Error(`task upload seed failed: ${uploaded.status}`);
        }
        const prompted = await fetch(`/api/tasks/${taskId}/prompts`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            prompt: `Inspect the planner changes\n\nAttached files:\n- ${path}`,
            model: "gpt-5.6-sol",
            effort: "xhigh",
            permissionMode: "approveForMe",
            speed: "default",
            activeTurnId: null,
            imagePaths: [path],
          }),
        });
        if (!prompted.ok) {
          throw new Error(`task prompt seed failed: ${prompted.status}`);
        }
      },
      { taskId, image },
    );

    await page.evaluate(async (taskId) => {
      const approved = await fetch(
        `/api/tasks/${taskId}/approvals/approval_1`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision: "allow" }),
        },
      );
      if (!approved.ok) {
        throw new Error(`approval seed failed: ${approved.status}`);
      }
    }, taskId);
  };

  return {
    contextPath,
    taskId,
    now,
    pageErrors,
    createRequested,
    releaseCreateResponse,
    initialPromptRequested,
    releaseInitialPrompt,
    rejectInitialPrompt,
    followUpRequested,
    releaseFollowUpResponse,
    canonicalFollowUpRequested,
    releaseCanonicalFollowUpResponse,
    eventRecord,
    detailResponse,
    updateTask,
    seedCompletedTask,
    get task() {
      return task;
    },
    get events() {
      return events;
    },
    set events(value) {
      events = value;
    },
    get createTaskRequests() {
      return createTaskRequests;
    },
    get initialPromptRequests() {
      return initialPromptRequests;
    },
    get initialPromptBody() {
      return initialPromptBody;
    },
    get followUpRequests() {
      return followUpRequests;
    },
    get uploads() {
      return uploads;
    },
    get discardedUploads() {
      return discardedUploads;
    },
    get taskDetailReadRequests() {
      return taskDetailReadRequests;
    },
    get approvalRequests() {
      return approvalRequests;
    },
    set omitCompletedCommandFromDetail(value) {
      omitCompletedCommandFromDetail = value;
    },
  };
}
