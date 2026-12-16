import { expect, test } from "@playwright/test";
import { activateActionHint } from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import { importPageModule } from "../support/page-modules.js";
import {
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";

const taskId = "thread_event_capsule";
const turnId = "turn_event_capsule";
const now = 1_767_450_000_000;

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await installEventSourceMock(page, {
    registryKey: "__eventCapsuleSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
});

test("a capsule reads the same in a running turn and in its folded work details", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const work = [
    approvalResolved(now + 1_000),
    compaction("compacted", "completed", now + 2_000),
    compaction("failed", "failed", now + 3_000),
    waited(now + 3_500),
  ];
  const said = [
    "Approved by OpenAI · 12% concern",
    "Context compacted",
    "Context compaction failed",
    "Waited 16s",
  ];

  await openTask(page, task("active"), [started(), prompt(), ...work]);
  const running = page.locator(".task-event-status caffold-event-capsule");
  await expect(running.locator(".task-event-capsule")).toHaveText(said);
  const runningLines = await capsuleLines(running);

  await openTask(page, task("idle"), [
    started(),
    prompt(),
    ...work,
    finalMessage(now + 4_000),
    turnCompleted(now + 5_000),
  ]);
  await activateActionHint(page, /Expand (?:Worked for|Work details)/);
  const folded = page.locator(".task-work-details-capsule caffold-event-capsule");
  await expect(folded.locator(".task-event-capsule")).toHaveText(said);
  const foldedLines = await capsuleLines(folded);

  expect(foldedLines.map(({ look }) => look)).toEqual(
    runningLines.map(({ look }) => look),
  );
  for (const line of foldedLines) {
    expect(Math.abs(line.startInset - line.endInset)).toBeLessThan(1);
  }
  expect(foldedLines.map(({ tone }) => tone)).toEqual(["muted", "muted", "danger", "muted"]);
  expect(foldedLines[2].look.background).not.toBe(foldedLines[1].look.background);
  expect(foldedLines[2].look.color).not.toBe(foldedLines[1].look.color);
  await captureReviewScreenshot(page, testInfo, "event-capsule-work-details");

  await setPageDisplayLocale(page, "ko");
  await expect(folded.locator(".task-event-capsule")).toHaveText([
    "Approved by OpenAI · 12% concern",
    "컨텍스트 압축 완료",
    "컨텍스트 압축 실패",
    "16초 대기",
  ]);
});

test("a capsule and its time stay centered and inside the line however narrow it is", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  const phone = testInfo.project.name === "phone";
  if (phone) {
    await page.setViewportSize({ width: 320, height: 700 });
  }
  await openTask(page, task("active"), [
    started(),
    prompt(),
    compaction("failed", "failed", now + 1_000),
  ]);
  await setPageDisplayLocale(page, "it");
  const row = page.locator('.task-event-status[data-event-type="context_compaction"]');
  const capsule = row.locator("caffold-event-capsule");
  await expect(capsule.locator(".task-event-capsule")).toHaveText(
    "Compattazione del contesto non riuscita",
  );

  const [line] = await capsuleLines(capsule);
  expect(line.chip.left).toBeGreaterThanOrEqual(line.host.left);
  expect(line.chip.right).toBeLessThanOrEqual(line.host.right);
  if (phone) {
    // Italian's failure phrase and its time do not fit one 320px line, so the
    // time moves under the capsule and each is centered on its own.
    expect(line.time.top).toBeGreaterThanOrEqual(line.chip.bottom);
    expect(Math.abs(center(line.chip) - center(line.host))).toBeLessThan(1);
    expect(Math.abs(center(line.time) - center(line.host))).toBeLessThan(1);
    await captureReviewScreenshot(page, testInfo, "event-capsule-long-phrase");

    // At the largest interface size the phrase is wider than the line, so it
    // wraps inside the capsule.
    const settingsModule = await importPageModule(page, "/assets/settings.js");
    await settingsModule.evaluate((settings) => {
      settings.setAppearanceRangeSetting("interfaceScalePercent", 120);
    });
    await expect
      .poll(async () => (await capsuleLines(capsule))[0].chip.height)
      .toBeGreaterThan(line.chip.height * 1.5);
    const [wrapped] = await capsuleLines(capsule);
    expect(wrapped.chip.left).toBeGreaterThanOrEqual(wrapped.host.left);
    expect(wrapped.chip.right).toBeLessThanOrEqual(wrapped.host.right);
    expect(wrapped.overflow).toBe(0);
    await captureReviewScreenshot(page, testInfo, "event-capsule-wrapped-phrase");
  } else {
    expect(Math.abs(middle(line.chip) - middle(line.time))).toBeLessThan(1);
    expect(Math.abs(line.startInset - line.endInset)).toBeLessThan(1);
    await captureReviewScreenshot(page, testInfo, "event-capsule-long-phrase");

    await setPageDisplayLocale(page, "ar");
    await expect(capsule.locator(".task-event-capsule")).toHaveText("فشل ضغط السياق");
    const [rtl] = await capsuleLines(capsule);
    expect(rtl.time.right).toBeLessThanOrEqual(rtl.chip.left);
    expect(Math.abs(rtl.startInset - rtl.endInset)).toBeLessThan(1);
  }
});

// Each capsule's own look and where its pill and time sit on its line.
async function capsuleLines(capsules) {
  return capsules.evaluateAll((hosts) =>
    hosts.map((host) => {
      const chip = host.shadowRoot.querySelector(".task-event-capsule");
      const time = host.shadowRoot.querySelector("time");
      const style = getComputedStyle(chip);
      const box = (element) => {
        const { top, bottom, left, right, height } = element.getBoundingClientRect();
        return { top, bottom, left, right, height };
      };
      const lineBox = box(host);
      const chipBox = box(chip);
      const timeBox = box(time);
      const start = Math.min(chipBox.left, timeBox.left);
      const end = Math.max(chipBox.right, timeBox.right);
      return {
        host: lineBox,
        chip: chipBox,
        time: timeBox,
        startInset: start - lineBox.left,
        endInset: lineBox.right - end,
        overflow: chip.scrollWidth - chip.clientWidth,
        tone: chip.dataset.tone,
        look: {
          height: chipBox.height,
          radius: style.borderTopLeftRadius,
          border: style.borderTopColor,
          background: style.backgroundColor,
          color: style.color,
          fontSize: style.fontSize,
          hostHeight: lineBox.height,
        },
      };
    }),
  );
}

function center(box) {
  return (box.left + box.right) / 2;
}

function middle(box) {
  return (box.top + box.bottom) / 2;
}

function task(state) {
  return {
    id: taskId,
    taskId,
    ...(state === "active"
      ? canonicalTaskState("active", {
          turnId,
          startedAtMs: now,
          latestTurnStatus: "inProgress",
        })
      : canonicalTaskState("idle", { latestTurnStatus: "completed" })),
    title: "Event capsules",
    preview: "Compacting",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Compacting",
    unseen: false,
  };
}

function started() {
  return turnEvent("event_turn_started", "turn_started", "turn started", now, {
    status: "inProgress",
  });
}

function prompt() {
  return turnEvent("event_prompt", "user_message", "user message", now + 100, {
    itemId: "prompt",
    text: "Summarize the release notes.",
  });
}

function approvalResolved(anchorMs) {
  return turnEvent(
    "approval_resolved:approval-1",
    "approval_resolved",
    "Approved by OpenAI · 12% concern",
    anchorMs,
    { approvalId: "approval-1", outcome: "decided" },
  );
}

function compaction(itemId, status, anchorMs) {
  const summary = {
    inProgress: "Compacting context",
    completed: "Context compacted",
    failed: "Context compaction failed",
  }[status];
  return turnEvent(`${turnId}:${itemId}`, "context_compaction", summary, anchorMs, {
    itemId,
    status,
  });
}

// A wait that new input ended before the 20 seconds it asked for.
function waited(anchorMs) {
  return turnEvent(`${turnId}:wait`, "wait", "Waited", anchorMs, {
    itemId: "wait",
    status: "completed",
    requestedMs: 20_000,
    waitedMs: 15_723,
  });
}

function finalMessage(anchorMs) {
  return turnEvent("event_final", "assistant_message", "assistant message", anchorMs, {
    itemId: "final",
    phase: "final",
    text: "The notes are summarized.",
  });
}

function turnCompleted(anchorMs) {
  return turnEvent("event_turn_completed", "turn_completed", "turn completed", anchorMs, {
    status: "completed",
  });
}

function turnEvent(id, type, summary, anchorMs, payload = {}) {
  return {
    id,
    taskId,
    type,
    summary,
    observedMs: anchorMs,
    payload: { turnId, ...payload },
    position: { anchorMs, index: 0 },
  };
}

function taskDetail(task, events) {
  return {
    taskId: task.taskId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task,
    events,
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
  };
}

async function openTask(page, task, events) {
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${taskId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, events) }),
  );
  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, events));
}
