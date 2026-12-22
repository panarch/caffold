import { expect, test } from "@playwright/test";
import { copyFile, rm, writeFile } from "node:fs/promises";

import { repositoryPath } from "../../repository-paths.mjs";
import { activateActionHint } from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { captureReviewScreenshot } from "../support/task-fixtures.js";
import { openCompletedTaskForReview } from "../support/task-review-test.js";

// Every project reviews the same workspace at once. Each video is written under
// a name unique to the running test, inside an existing directory the file
// tree keeps collapsed.
const VIDEO_DIRECTORY = "planner";

// Two 30-second VP8 videos every browser here plays, one 160 by 90 pixels and
// one 90 by 160, each smaller than any viewer draws it.
const LANDSCAPE = "frontend/tests/e2e/fixtures/landscape-video.webm";
const PORTRAIT = "frontend/tests/e2e/fixtures/portrait-video.webm";
const SECONDS = 30;

function videoName(testInfo, suffix = ".webm") {
  return `review-video-${testInfo.testId}-${testInfo.repeatEachIndex}${suffix}`;
}

function videoRoute(testInfo, suffix) {
  return `${VIDEO_DIRECTORY}/${videoName(testInfo, suffix)}`;
}

function videoPath(testInfo, suffix) {
  return repositoryPath(
    `frontend/tests/e2e/fixtures/home/src/${VIDEO_DIRECTORY}`,
    videoName(testInfo, suffix),
  );
}

const written = new Set();

async function writeVideo(testInfo, fixture, suffix = ".webm") {
  const path = videoPath(testInfo, suffix);
  written.add(path);
  await copyFile(repositoryPath(fixture), path);
}

test.beforeEach(async ({ page }, testInfo) => {
  await installBrowserDefaults(page);
  await writeVideo(testInfo, LANDSCAPE);
});

test.afterEach(async () => {
  await Promise.all([...written].map((path) => rm(path, { force: true })));
  written.clear();
});

// The viewer asks the file's address for its size and version, and the player
// streams from that address with the version added.
function videoRequests(page, testInfo, suffix = ".webm") {
  const address = `/api/document\\?path=${encodeURIComponent(`src/${videoRoute(testInfo, suffix)}`)
    .replaceAll(".", "\\.")}`;
  const checks = new RegExp(`${address}$`);
  const streamed = new RegExp(`${address}&version=`);
  const requests = { checks: [], streamed: [] };
  page.on("request", (request) => {
    if (checks.test(request.url())) {
      requests.checks.push(request);
    } else if (streamed.test(request.url())) {
      requests.streamed.push(request);
    }
  });
  return { checks, streamed, requests };
}

async function openVideo(page, testInfo, { view = "preview", suffix } = {}) {
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await page.goto(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=${view}` +
      `&file=${encodeURIComponent(videoRoute(testInfo, suffix))}`,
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
    source: element.getAttribute("src"),
  }));
}

async function startPlaying(player) {
  await player.focus();
  await player.press("Space");
  await expect.poll(async () => (await playback(player)).time).toBeGreaterThan(0.2);
}

// The room the player fills: the viewer's box inside its padding.
function room(viewer) {
  return viewer.evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left + Number.parseFloat(style.paddingLeft),
      right: rect.right - Number.parseFloat(style.paddingRight),
      top: rect.top + Number.parseFloat(style.paddingTop),
      bottom: rect.bottom - Number.parseFloat(style.paddingBottom),
    };
  });
}

// The player fills the room one way at the video's proportions and sits in
// its middle the other way.
async function expectFilled(viewer, player, ratio) {
  const [space, box] = await Promise.all([room(viewer), player.boundingBox()]);
  expect(box.width / box.height).toBeCloseTo(ratio, 1);
  expect(box.x).toBeGreaterThanOrEqual(space.left - 0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(space.right + 0.5);
  expect(box.y).toBeGreaterThanOrEqual(space.top - 0.5);
  expect(box.y + box.height).toBeLessThanOrEqual(space.bottom + 0.5);
  const fillsWidth = Math.abs(box.width - (space.right - space.left)) <= 1;
  const fillsHeight = Math.abs(box.height - (space.bottom - space.top)) <= 1;
  expect(fillsWidth || fillsHeight).toBe(true);
  expect(Math.abs(box.x - space.left - (space.right - box.x - box.width))).toBeLessThanOrEqual(1);
  expect(Math.abs(box.y - space.top - (space.bottom - box.y - box.height))).toBeLessThanOrEqual(1);
}

test("plays a video in the browser's own player, as large as the viewer holds", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { requests } = videoRequests(page, testInfo);

  // A video has no source text, so a Source route, as a conversation's file
  // link opens, normalizes to Preview.
  const { taskScenario, taskReview } = await openVideo(page, testInfo, { view: "source" });
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=preview` +
      `&file=${encodeURIComponent(videoRoute(testInfo))}`,
  );
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  await expect(fileViewer.getByRole("button", { name: "Source", exact: true })).toBeHidden();
  await expect(fileViewer.getByRole("button", { name: "Zoom", exact: true })).toHaveCount(0);

  const viewer = fileViewer.locator("caffold-video-viewer");
  await expect(viewer).toHaveAttribute("data-render-state", "video");
  await expect(viewer).toHaveAttribute("role", "region");
  await expect(viewer).toHaveAttribute("aria-label", "Video preview");
  const player = viewer.locator("video");
  await expect(player).toHaveJSProperty("controls", true);
  await expect(player).toHaveJSProperty("playsInline", true);
  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(SECONDS, 1);
  // It never starts by itself.
  expect(await playback(player)).toMatchObject({ paused: true, time: 0 });

  // A video of 160 by 90 pixels is drawn larger, at its own proportions.
  await expectFilled(viewer, player, 16 / 9);
  expect((await player.boundingBox()).width).toBeGreaterThan(160);

  // One request asks for the file's size and version; the player streams from
  // the address naming that version.
  expect(requests.checks).toHaveLength(1);
  expect(await requests.checks[0].headerValue("range")).toBe("bytes=0-0");
  const { source } = await playback(player);
  const version = new URL(source).searchParams.get("version");
  expect(version).toBeTruthy();
  expect(requests.streamed.length).toBeGreaterThan(0);
  for (const request of requests.streamed) {
    expect(new URL(request.url()).searchParams.get("version")).toBe(version);
  }

  await captureReviewScreenshot(page, testInfo, "tasks-video-preview");
});

test("a tall video fills the viewer's height", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await writeVideo(testInfo, PORTRAIT);
  const { taskReview } = await openVideo(page, testInfo);
  const viewer = taskReview.locator("caffold-video-viewer");
  const player = viewer.locator("video");
  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(SECONDS, 1);

  await expectFilled(viewer, player, 9 / 16);
});

test("plays, pauses and seeks the video from the keyboard", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { taskReview } = await openVideo(page, testInfo);
  const player = taskReview.locator("caffold-video-viewer video");
  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(SECONDS, 1);

  // Action Hints reach the player, and its own keys play and pause it.
  await activateActionHint(page, "Video preview");
  await expect(player).toBeFocused();
  await page.keyboard.press("Space");
  await expect.poll(async () => (await playback(player)).time).toBeGreaterThan(0.2);
  await page.keyboard.press("Space");
  await expect.poll(async () => (await playback(player)).paused).toBe(true);

  // The server sends any part of the video, so any place in it can be reached.
  await player.evaluate((element) => {
    element.currentTime = 25;
  });
  await expect.poll(async () => (await playback(player)).time).toBe(25);
  expect(await player.evaluate((element) => element.seekable.end(0))).toBeCloseTo(SECONDS, 1);
});

test("stops the video it played and its fetching when another video opens", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await writeVideo(testInfo, PORTRAIT, "-second.webm");
  const { taskScenario, taskReview } = await openVideo(page, testInfo);
  const viewer = taskReview.locator("caffold-video-viewer");
  const player = viewer.locator("video");
  await startPlaying(player);
  const first = await player.elementHandle();
  const { source } = await playback(player);

  await taskReview
    .locator("caffold-file-navigator")
    .locator(`button[data-file-tree-path="src/${videoRoute(testInfo, "-second.webm")}"]`)
    .click();
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=preview` +
      `&file=${encodeURIComponent(videoRoute(testInfo, "-second.webm"))}`,
  );

  await expect.poll(async () => (await playback(player)).source).not.toBe(source);
  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(SECONDS, 1);
  expect(await playback(player)).toMatchObject({ paused: true, time: 0 });
  await expectFilled(viewer, player, 9 / 16);
  // The first player stopped and has no address left to fetch from.
  expect(await first.evaluate((element) => ({
    paused: element.paused,
    source: element.getAttribute("src"),
  }))).toEqual({ paused: true, source: null });
});

test("stops playing while Review is off the screen and shows the video again on return", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openVideo(page, testInfo);
  const player = taskReview.locator("caffold-video-viewer video");
  await startPlaying(player);
  const shown = await player.elementHandle();

  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(player).toBeHidden();
  expect(await shown.evaluate((element) => ({
    paused: element.paused,
    source: element.getAttribute("src"),
  }))).toEqual({ paused: true, source: null });

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(SECONDS, 1);
  expect(await playback(player)).toMatchObject({ paused: true, time: 0 });
});

test("keeps playing when a check finds the file unchanged", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const { checks, requests } = videoRequests(page, testInfo);
  const { taskReview } = await openVideo(page, testInfo);
  const navigator = taskReview.locator("caffold-file-navigator");
  // The refresh below reports a change only to a file the navigator has
  // listed and selected.
  await expect(
    navigator.locator(`button[data-file-tree-path="src/${videoRoute(testInfo)}"]`),
  ).toHaveAttribute("aria-current", "true");
  const player = taskReview.locator("caffold-video-viewer video");
  await startPlaying(player);
  const shown = await player.elementHandle();
  const { source } = await playback(player);
  const read = requests.checks.length;

  // The next check can start only after the unchanged answer is accepted.
  const unchangedAnswer = heldResponse();
  await page.route(checks, async (route) => {
    await unchangedAnswer.held;
    await route.continue();
  }, { times: 1 });
  const checking = page.waitForRequest(checks);
  await navigator.evaluate((element) => element.requestRefresh({ selected: true }));
  await checking;
  const nextCheck = page.waitForRequest(checks);
  await navigator.evaluate((element) => element.requestRefresh({ selected: true }));
  unchangedAnswer.letThrough();
  await nextCheck;

  // Each check is one request, whose version says the file is as it was.
  expect(requests.checks).toHaveLength(read + 2);
  expect(await playback(player)).toMatchObject({ paused: false, source });
  expect(await player.evaluate((element, before) => element === before, shown)).toBe(true);
});

test("a newer copy of the video waits, paused, where the one before it was", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const { checks } = videoRequests(page, testInfo);
  const { taskReview } = await openVideo(page, testInfo);
  const navigator = taskReview.locator("caffold-file-navigator");
  await expect(
    navigator.locator(`button[data-file-tree-path="src/${videoRoute(testInfo)}"]`),
  ).toHaveAttribute("aria-current", "true");
  const viewer = taskReview.locator("caffold-video-viewer");
  const player = viewer.locator("video");
  await startPlaying(player);
  // It plays on until the newer copy replaces it, so it stops at this point or later.
  const { source, time: playedTo } = await playback(player);

  await writeVideo(testInfo, PORTRAIT);
  const reread = page.waitForResponse(checks);
  await navigator.evaluate((element) => element.requestRefresh({ selected: true }));
  await reread;

  await expect.poll(async () => (await playback(player)).source).not.toBe(source);
  await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(SECONDS, 1);
  await expect.poll(async () => (await playback(player)).time).toBeGreaterThanOrEqual(playedTo);
  const after = await playback(player);
  expect(after.paused).toBe(true);
  expect(after.time).toBeLessThan(SECONDS / 2);
  await expectFilled(viewer, player, 9 / 16);
});

test("says when the browser cannot play a file, and keeps its Download", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const path = videoPath(testInfo, ".mp4");
  written.add(path);
  await writeFile(path, Buffer.from("not a video\n".repeat(64)));
  const { taskReview } = await openVideo(page, testInfo, { suffix: ".mp4" });
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  const viewer = fileViewer.locator("caffold-video-viewer");

  await expect(viewer).toHaveAttribute("data-render-state", "unplayable");
  await expect(viewer).toHaveText(
    "This browser cannot play this video file. Save it with Download in Show details to play it in another app.",
  );
  await expect(viewer.locator("video")).toHaveCount(0);
  await fileViewer.getByRole("button", { name: `Show details for ${videoName(testInfo, ".mp4")}` }).click();
  await expect(fileViewer.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    new RegExp(`/api/download\\?path=${encodeURIComponent(`src/${videoRoute(testInfo, ".mp4")}`).replaceAll(".", "\\.")}$`),
  );
});

test("says when a file could not be loaded, and keeps its Download", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { checks } = videoRequests(page, testInfo);
  await page.route(checks, (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "not_found", message: "path not found" },
      }),
    }));

  const { taskReview } = await openVideo(page, testInfo);
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  const viewer = fileViewer.locator("caffold-video-viewer");

  await expect(viewer).toHaveAttribute("data-render-state", "unreadable");
  await expect(viewer).toHaveText(
    "This video file could not be loaded. You can still save it with Download in Show details.",
  );
  await expect(viewer.locator("video")).toHaveCount(0);
  await fileViewer.getByRole("button", { name: `Show details for ${videoName(testInfo)}` }).click();
  await expect(fileViewer.getByRole("link", { name: "Download" })).toBeVisible();
});

test("a video opened while another is asked for replaces it before it is shown", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await writeVideo(testInfo, PORTRAIT, "-second.webm");
  const { checks } = videoRequests(page, testInfo);
  const firstAnswer = heldResponse();
  let firstReleased;
  const released = new Promise((resolve) => {
    firstReleased = resolve;
  });
  await page.route(checks, async (route) => {
    await firstAnswer.held;
    await route.continue().catch(() => {});
    firstReleased();
  });

  try {
    const firstAsked = page.waitForRequest(checks);
    const { taskReview } = await openVideo(page, testInfo);
    await firstAsked;
    const viewer = taskReview.locator("caffold-video-viewer");
    await expect(viewer).toHaveAttribute("data-render-state", "loading");

    const cancelled = page.waitForEvent("requestfailed", (request) => checks.test(request.url()));
    await taskReview
      .locator("caffold-file-navigator")
      .locator(`button[data-file-tree-path="src/${videoRoute(testInfo, "-second.webm")}"]`)
      .click();
    const player = viewer.locator("video");
    await expect.poll(async () => (await playback(player)).duration).toBeCloseTo(SECONDS, 1);

    // The first video's request was let go of, so letting its answer through
    // leaves the second video in place, alone.
    firstAnswer.letThrough();
    await released;
    await cancelled;
    await expect(player).toHaveCount(1);
    expect(await playback(player)).toMatchObject({ paused: true, time: 0 });
    expect((await playback(player)).source).toContain(encodeURIComponent(videoName(testInfo, "-second.webm")));
  } finally {
    firstAnswer.letThrough();
  }
});

test("stops playing once the viewer waits for a file of another kind", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const sourceAnswer = heldResponse();
  const sourcePattern = /\/api\/file\?path=src%2Fplanner\.rs(?:&|$)/;
  const { taskReview } = await openVideo(page, testInfo);
  const player = taskReview.locator("caffold-video-viewer video");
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

  // Past the short wait the video stays, faded and out of reach, and still.
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  await expect(fileViewer.locator("caffold-video-viewer")).toHaveAttribute("inert", "");
  expect(await playback(player)).toMatchObject({ paused: true });

  sourceAnswer.letThrough();
  await expect(fileViewer.locator("caffold-code-viewer")).toBeVisible();
  await expect(fileViewer.locator("caffold-video-viewer")).toHaveCount(0);
});
