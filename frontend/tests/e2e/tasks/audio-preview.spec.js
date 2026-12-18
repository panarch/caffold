import { expect, test } from "@playwright/test";
import { rm, writeFile } from "node:fs/promises";

import { repositoryPath } from "../../repository-paths.mjs";
import { activateActionHint } from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { captureReviewScreenshot } from "../support/task-fixtures.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import { installTaskReviewFixture } from "../support/task-review-fixture.js";
import { openCompletedTaskForReview } from "../support/task-review-test.js";
import { toneWav } from "../support/wav-fixture.js";

// Every project reviews the same workspace at once. Each sound is written under
// a name unique to the running test, inside an existing directory the file
// tree keeps collapsed.
const AUDIO_DIRECTORY = "planner";

function audioName(testInfo, suffix = ".wav") {
  return `review-audio-${testInfo.testId}-${testInfo.repeatEachIndex}${suffix}`;
}

function audioRoute(testInfo, suffix) {
  return `${AUDIO_DIRECTORY}/${audioName(testInfo, suffix)}`;
}

function audioPath(testInfo, suffix) {
  return repositoryPath(
    `frontend/tests/e2e/fixtures/home/src/${AUDIO_DIRECTORY}`,
    audioName(testInfo, suffix),
  );
}

const written = new Set();

// A test that checks what stopped a sound plays one long enough that it cannot
// have ended by itself, however slow the run.
const LONG_SECONDS = 60;

async function writeAudio(testInfo, bytes, suffix = ".wav") {
  const path = audioPath(testInfo, suffix);
  written.add(path);
  await writeFile(path, bytes);
}

test.beforeEach(async ({ page }, testInfo) => {
  await installBrowserDefaults(page);
  await writeAudio(testInfo, toneWav(4));
});

test.afterEach(async () => {
  await Promise.all([...written].map((path) => rm(path, { force: true })));
  written.clear();
});

function audioRequests(page, testInfo, suffix = ".wav") {
  const pattern = new RegExp(
    `/api/document\\?path=${encodeURIComponent(`src/${audioRoute(testInfo, suffix)}`)
      .replaceAll(".", "\\.")}`,
  );
  const requests = [];
  page.on("request", (request) => {
    if (pattern.test(request.url())) {
      requests.push(request.url());
    }
  });
  return { pattern, requests };
}

async function openAudio(page, testInfo, { view = "preview", suffix } = {}) {
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await page.goto(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=${view}` +
      `&file=${encodeURIComponent(audioRoute(testInfo, suffix))}`,
  );
  return { taskScenario, tasksPage, taskReview };
}

// A response held back until the test lets it through.
function heldResponse() {
  let letThrough;
  const held = new Promise((resolve) => {
    letThrough = resolve;
  });
  return { held, letThrough };
}

// What the player is doing, read from the element itself.
function playback(player) {
  return player.evaluate((element) => ({
    paused: element.paused,
    time: element.currentTime,
    duration: element.duration,
    source: element.src,
  }));
}

// Whether the page still holds what a Blob URL named.
function blobUrlAlive(page, url) {
  return page.evaluate((address) =>
    fetch(address).then(() => true, () => false), url);
}

async function startPlaying(player) {
  await player.focus();
  await player.press("Space");
  await expect.poll(async () => (await playback(player)).time).toBeGreaterThan(0.2);
}

test("plays an audio file in the browser's own player, the only representation it has", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { requests } = audioRequests(page, testInfo);

  // A sound has no source text, so a Source route, as a conversation's file
  // link opens, normalizes to Preview.
  const { taskScenario, taskReview } = await openAudio(page, testInfo, { view: "source" });
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=preview` +
      `&file=${encodeURIComponent(audioRoute(testInfo))}`,
  );
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  await expect(fileViewer.getByRole("button", { name: "Source", exact: true })).toBeHidden();
  await expect(fileViewer.getByRole("button", { name: "Zoom", exact: true })).toHaveCount(0);

  const viewer = fileViewer.locator("caffold-audio-viewer");
  await expect(viewer).toHaveAttribute("data-render-state", "audio");
  await expect(viewer).toHaveAttribute("role", "region");
  await expect(viewer).toHaveAttribute("aria-label", "Audio preview");
  const player = viewer.locator("audio");
  await expect(player).toHaveJSProperty("controls", true);
  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(4, 1);
  // It never starts by itself.
  expect(await playback(player)).toMatchObject({ paused: true, time: 0 });
  expect(requests).toHaveLength(1);

  // The player sits in the middle of the viewer at the width the browser draws
  // it, narrowed to the room there is.
  const [room, box] = await Promise.all([
    viewer.evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left + Number.parseFloat(style.paddingLeft),
        right: rect.right - Number.parseFloat(style.paddingRight),
        top: rect.top,
        bottom: rect.bottom,
      };
    }),
    player.boundingBox(),
  ]);
  expect(box.x).toBeGreaterThanOrEqual(room.left - 0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(room.right + 0.5);
  expect(Math.abs(box.x - room.left - (room.right - box.x - box.width))).toBeLessThanOrEqual(1);
  expect(box.y).toBeGreaterThan(room.top);
  expect(box.y + box.height).toBeLessThan(room.bottom);

  await captureReviewScreenshot(page, testInfo, "tasks-audio-preview");
});

test("plays, pauses and seeks the file from the keyboard", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { taskReview } = await openAudio(page, testInfo);
  const player = taskReview.locator("caffold-audio-viewer audio");
  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(4, 1);

  // Action Hints reach the player, and its own keys play and pause it.
  await activateActionHint(page, "Audio preview");
  await expect(player).toBeFocused();
  await page.keyboard.press("Space");
  await expect.poll(async () => (await playback(player)).time).toBeGreaterThan(0.2);
  await page.keyboard.press("Space");
  await expect.poll(async () => (await playback(player)).paused).toBe(true);

  // The file is all in the page, so any place in it can be reached at once.
  await player.evaluate((element) => {
    element.currentTime = 3;
  });
  await expect.poll(async () => (await playback(player)).time).toBe(3);
  expect(await player.evaluate((element) => element.seekable.end(0))).toBeCloseTo(4, 1);
});

test("stops the file it played and lets it go when another audio file opens", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await writeAudio(testInfo, toneWav(LONG_SECONDS));
  await writeAudio(testInfo, toneWav(2), "-second.wav");
  const { taskScenario, taskReview } = await openAudio(page, testInfo);
  const viewer = taskReview.locator("caffold-audio-viewer");
  const player = viewer.locator("audio");
  await startPlaying(player);
  const first = await player.elementHandle();
  const { source } = await playback(player);

  await taskReview
    .locator("caffold-file-navigator")
    .locator(`button[data-file-tree-path="src/${audioRoute(testInfo, "-second.wav")}"]`)
    .click();
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=preview` +
      `&file=${encodeURIComponent(audioRoute(testInfo, "-second.wav"))}`,
  );

  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(2, 1);
  expect(await playback(player)).toMatchObject({ paused: true, time: 0 });
  expect(await first.evaluate((element) => element.paused)).toBe(true);
  expect(await blobUrlAlive(page, source)).toBe(false);
});

test("stops playing while Review is off the screen and shows the file again on return", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await writeAudio(testInfo, toneWav(LONG_SECONDS));
  const { tasksPage, taskReview } = await openAudio(page, testInfo);
  const player = taskReview.locator("caffold-audio-viewer audio");
  await startPlaying(player);
  const shown = await player.elementHandle();
  const { source } = await playback(player);

  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(player).toBeHidden();
  expect(await shown.evaluate((element) => element.paused)).toBe(true);
  expect(await blobUrlAlive(page, source)).toBe(false);

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(LONG_SECONDS, 1);
  expect(await playback(player)).toMatchObject({ paused: true, time: 0 });
});

test("keeps playing when a check finds the file unchanged", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await writeAudio(testInfo, toneWav(LONG_SECONDS));
  const { pattern, requests } = audioRequests(page, testInfo);
  const { taskReview } = await openAudio(page, testInfo);
  const navigator = taskReview.locator("caffold-file-navigator");
  // The refresh below reports a change only to a file the navigator has
  // listed and selected.
  await expect(
    navigator.locator(`button[data-file-tree-path="src/${audioRoute(testInfo)}"]`),
  ).toHaveAttribute("aria-current", "true");
  const player = taskReview.locator("caffold-audio-viewer audio");
  await startPlaying(player);
  const shown = await player.elementHandle();
  const { source } = await playback(player);
  const read = requests.length;

  // The next check can start only after the unchanged answer is accepted.
  const unchangedAnswer = heldResponse();
  await page.route(pattern, async (route) => {
    await unchangedAnswer.held;
    await route.continue();
  }, { times: 1 });
  const checking = page.waitForRequest(pattern);
  await navigator.evaluate((element) => element.requestRefresh({ selected: true }));
  await checking;
  const nextCheck = page.waitForRequest(pattern);
  await navigator.evaluate((element) => element.requestRefresh({ selected: true }));
  unchangedAnswer.letThrough();
  await nextCheck;

  // Each check is one request, whose version says the file is as it was.
  expect(requests).toHaveLength(read + 2);
  const after = await playback(player);
  expect(after).toMatchObject({ paused: false, source });
  expect(await player.evaluate((element, before) => element === before, shown)).toBe(true);
});

test("a newer copy of the file waits, paused, where the one before it was", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const { pattern } = audioRequests(page, testInfo);
  const { taskReview } = await openAudio(page, testInfo);
  const navigator = taskReview.locator("caffold-file-navigator");
  await expect(
    navigator.locator(`button[data-file-tree-path="src/${audioRoute(testInfo)}"]`),
  ).toHaveAttribute("aria-current", "true");
  const player = taskReview.locator("caffold-audio-viewer audio");
  await startPlaying(player);
  // It plays on until the newer copy replaces it, so it stops at this point or later.
  const { source, time: playedTo } = await playback(player);

  await writeAudio(testInfo, toneWav(6));
  const reread = page.waitForResponse(pattern);
  await navigator.evaluate((element) => element.requestRefresh({ selected: true }));
  await reread;

  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(6, 1);
  const after = await playback(player);
  expect(after.paused).toBe(true);
  expect(after.source).not.toBe(source);
  expect(after.time).toBeGreaterThanOrEqual(playedTo);
  expect(after.time).toBeLessThanOrEqual(4);
  expect(await blobUrlAlive(page, source)).toBe(false);
});

test("says when the browser cannot play a file, and keeps its Download", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await writeAudio(testInfo, Buffer.from("not a sound\n".repeat(64)), ".mp3");
  const { taskReview } = await openAudio(page, testInfo, { suffix: ".mp3" });
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  const viewer = fileViewer.locator("caffold-audio-viewer");

  await expect(viewer).toHaveAttribute("data-render-state", "unplayable");
  await expect(viewer).toHaveText(
    "This browser cannot play this audio file. Save it with Download in Show details to play it in another app.",
  );
  await expect(viewer.locator("audio")).toHaveCount(0);
  await fileViewer.getByRole("button", { name: `Show details for ${audioName(testInfo, ".mp3")}` }).click();
  await expect(fileViewer.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    new RegExp(`/api/download\\?path=${encodeURIComponent(`src/${audioRoute(testInfo, ".mp3")}`).replaceAll(".", "\\.")}$`),
  );
});

test("says when a file could not be loaded, and keeps its Download", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { pattern } = audioRequests(page, testInfo);
  await page.route(pattern, (route) =>
    route.fulfill({
      status: 413,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "file_too_large", message: "file is too large" },
      }),
    }));

  const { taskReview } = await openAudio(page, testInfo);
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  const viewer = fileViewer.locator("caffold-audio-viewer");

  await expect(viewer).toHaveAttribute("data-render-state", "unreadable");
  await expect(viewer).toHaveText(
    "This audio file could not be loaded. You can still save it with Download in Show details.",
  );
  await expect(taskReview.locator("caffold-file-navigator")).toBeVisible();
  await fileViewer.getByRole("button", { name: `Show details for ${audioName(testInfo)}` }).click();
  await expect(fileViewer.getByRole("link", { name: "Download" })).toBeVisible();
});

test("a file opened while another loads replaces it before it is shown", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await writeAudio(testInfo, toneWav(2), "-second.wav");
  const { pattern } = audioRequests(page, testInfo);
  const firstAnswer = heldResponse();
  let firstReleased;
  const released = new Promise((resolve) => {
    firstReleased = resolve;
  });
  await page.route(pattern, async (route) => {
    await firstAnswer.held;
    await route.continue().catch(() => {});
    firstReleased();
  });

  try {
    const firstAsked = page.waitForRequest(pattern);
    const { taskReview } = await openAudio(page, testInfo);
    await firstAsked;
    const viewer = taskReview.locator("caffold-audio-viewer");
    await expect(viewer).toHaveAttribute("data-render-state", "loading");

    const cancelled = page.waitForEvent("requestfailed", (request) => pattern.test(request.url()));
    await taskReview
      .locator("caffold-file-navigator")
      .locator(`button[data-file-tree-path="src/${audioRoute(testInfo, "-second.wav")}"]`)
      .click();
    const player = viewer.locator("audio");
    await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(2, 1);

    // The first file's request was let go of, so letting its answer through
    // leaves the second file in place, alone.
    firstAnswer.letThrough();
    await released;
    await cancelled;
    await expect(player).toHaveCount(1);
    expect(await playback(player)).toMatchObject({ paused: true, time: 0 });
    expect((await playback(player)).duration).toBeCloseTo(2, 1);
  } finally {
    firstAnswer.letThrough();
  }
});

test("stops playing once the viewer waits for a file of another kind", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await writeAudio(testInfo, toneWav(LONG_SECONDS));
  const sourceAnswer = heldResponse();
  const sourcePattern = /\/api\/file\?path=src%2Fplanner\.rs(?:&|$)/;
  const { taskReview } = await openAudio(page, testInfo);
  const player = taskReview.locator("caffold-audio-viewer audio");
  await startPlaying(player);

  await page.route(sourcePattern, async (route) => {
    await sourceAnswer.held;
    await route.continue();
  });
  const asked = page.waitForRequest(sourcePattern);
  await taskReview
    .locator("caffold-file-navigator")
    .locator('button[data-file-tree-path="src/planner.rs"]')
    .click();
  await asked;

  // Past the short wait the file stays, faded and out of reach, and silent.
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  await expect(fileViewer.locator("caffold-audio-viewer")).toHaveAttribute("inert", "");
  expect(await playback(player)).toMatchObject({ paused: true });
  sourceAnswer.letThrough();
  await expect(fileViewer.locator("caffold-code-viewer")).toBeVisible();
  await expect(fileViewer.locator("caffold-audio-viewer")).toHaveCount(0);
});

test("a conversation's link to an audio file opens it in the player", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await installTaskReviewFixture(page);
  const name = audioName(testInfo);
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse: `The render is [${name}](${audioRoute(testInfo)}).`,
    fileLinks: [{
      eventId: "item-10", linkId: 0, target: audioRoute(testInfo),
      path: `src/${audioRoute(testInfo)}`, taskRelativePath: audioRoute(testInfo),
      status: "resolved",
    }],
  });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);

  await page.locator(".task-assistant-message caffold-markdown").getByRole("link", { name }).click();

  await expect(page).toHaveURL(
    `/tasks/${scenario.taskId}/review?nav=files&view=preview` +
      `&file=${encodeURIComponent(audioRoute(testInfo))}`,
  );
  const player = page.locator("caffold-tasks-page caffold-audio-viewer audio");
  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(4, 1);
  expect(await playback(player)).toMatchObject({ paused: true, time: 0 });
});
