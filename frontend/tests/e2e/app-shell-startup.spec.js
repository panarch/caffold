import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { installBrowserDefaults } from "./support/browser-defaults.js";

const fontId = "startup-example";
const font = {
  url: `/api/fonts/files/${"a".repeat(64)}`,
  weight: "100 900",
  format: "woff2",
};
const fixtureFont = fileURLToPath(
  new URL("../../assets/fonts/GeistSans-Variable.woff2", import.meta.url),
);

test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("a slow session check keeps the logo and bar in place as startup takes over", {
  tag: ["@all-viewports", "@webkit"]
}, async ({ page, context, browserName }, testInfo) => {
  const cookies = await context.cookies();
  await context.clearCookies();

  const session = Promise.withResolvers();
  const app = Promise.withResolvers();
  await page.route("**/api/auth/session", async (route) => {
    await session.promise;
    await route.fulfill({ status: 204 });
  });
  await page.route("**/assets/app.js", async (route) => {
    await app.promise;
    await route.continue();
  });

  try {
    const check = page.waitForRequest("**/api/auth/session");
    await page.goto("/tasks");
    await check;
    const entry = page.locator("main");
    await checkSessionDelay(entry);
    const logo = await entry.locator(".mark").boundingBox();
    const track = await entry.locator(".startup-track").boundingBox();
    await page.screenshot({ path: testInfo.outputPath("session-entry.png") });

    // The same browser is registered by the time the public entry reloads.
    await context.addCookies(cookies);
    session.resolve();
    const startup = page.locator("#app-startup");
    await checkMovingBar(startup);
    expect(await startup.locator(".startup-mark").boundingBox()).toEqual(logo);
    expect(await startup.locator(".startup-track").boundingBox()).toEqual(track);
    if (browserName === "chromium") {
      await page.screenshot({ path: testInfo.outputPath("session-startup.png") });
    }

    app.resolve();
    await expect(page.getByRole("region", { name: "Task workspace" })).toBeVisible();
  } finally {
    session.resolve();
    app.resolve();
  }
});

test("a restored workspace waits only while its session is being confirmed", {
  tag: ["@server-changes", "@webkit"]
}, async ({ page }) => {
  await page.goto("/tasks");
  const workspace = page.locator(".app-main");
  const wait = page.locator(".session-wait");
  await expect(workspace).toBeVisible();
  await expect(page.locator("#app-startup")).toBeHidden();

  const session = Promise.withResolvers();
  await page.route("**/api/auth/session", async (route) => {
    await session.promise;
    await route.continue();
  });

  try {
    // A startup response can start the shared check as soon as pagehide
    // marks the session pending, before pageshow resumes the workspace.
    const check = page.waitForRequest("**/api/auth/session");
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    });
    await expect(workspace).toBeHidden();
    await expect(wait).toHaveCSS("display", "none");

    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await check;
    await checkSessionDelay(wait);
    await expect(workspace).toBeHidden();

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(wait).toHaveCSS("animation-duration", "0s");
    await expect(wait).toHaveCSS("animation-delay", "1.8s");
    await expect(wait.locator("progress")).toHaveCSS("animation-name", "none");

    session.resolve();
    await expect(workspace).toBeVisible();
    await expect(wait).toBeHidden();
  } finally {
    session.resolve();
  }
});

async function checkSessionDelay(container) {
  // Seek the real CSS animation instead of racing a network response against a timer.
  const [before, during, after] = await container.evaluate((element) => {
    const [fade] = element.getAnimations();
    fade.pause();

    return [1799, 1890, 1980].map((time) => {
      fade.currentTime = time;
      return Number(getComputedStyle(element).opacity);
    });
  });

  expect(before).toBe(0);
  expect(during).toBeGreaterThan(0);
  expect(during).toBeLessThan(1);
  expect(after).toBe(1);
  await checkMovingBar(container);
}

async function checkMovingBar(container) {
  const progress = container.getByRole("progressbar");
  await expect(progress).toBeVisible();
  await expect(progress).not.toHaveAttribute("value", /./);
  await expect(progress).toHaveCSS("animation-duration", "1.2s");

  // In the middle of the track both ends must be rounded by the bar itself.
  const radius = await progress.evaluate((bar) => {
    const [motion] = bar.getAnimations();
    motion.pause();
    motion.currentTime = motion.effect.getTiming().delay + 600;
    return parseFloat(getComputedStyle(bar).borderRadius);
  });

  const bar = await progress.boundingBox();
  const track = await container.locator(".startup-track").boundingBox();
  expect(bar.width / track.width).toBeCloseTo(0.28);
  expect((bar.x - track.x) / track.width).toBeCloseTo(0.36);
  expect(radius).toBeGreaterThanOrEqual(bar.height / 2);
}

test("draws file progress before the selected font, then reveals the label and count together", {
  tag: ["@all-viewports", "@webkit"]
}, async ({ page, browserName }, testInfo) => {
  await page.addInitScript(() => {
    const workers = navigator.serviceWorker;
    Object.defineProperty(workers, "controller", {
      configurable: true,
      get() {
        delete workers.controller;
        return {
          postMessage(message, ports) {
            if (message.type === "caffold:get-startup-module-count") {
              ports[0].postMessage(900);
            }
          },
        };
      },
    });
  });
  const face = await holdCachedUiFont(page);
  const app = Promise.withResolvers();
  await page.route("**/assets/pages/layout.js", async (route) => {
    await app.promise;
    await route.continue();
  });

  try {
    await page.goto("/tasks", { waitUntil: "commit" });
    await face.requested;
    const startup = page.locator("#app-startup");
    const mark = startup.locator("img");
    const label = startup.locator("#startup-message");
    const count = startup.locator("#startup-count");
    const progress = startup.locator("progress");
    await expect(mark).toBeVisible();
    await expect(progress).toBeVisible();
    await expect(progress).toHaveAttribute("max", "900");
    await expect(progress).toHaveAttribute("value", /^[1-9]\d*$/);
    await expect(label).toBeHidden();
    await expect(count).toBeHidden();
    const before = await mark.boundingBox();

    face.release();
    await expect(label).toBeVisible();
    await expect(count).toBeVisible();
    await expect(count).toHaveText(/^[1-9]\d* \/ 900$/);
    await expect(label).toHaveCSS("font-family", /Caffold startup/);
    const after = await mark.boundingBox();
    expect(after).toEqual(before);
    if (browserName === "chromium") {
      await page.screenshot({ path: testInfo.outputPath("startup-progress.png"), animations: "disabled" });
    }

    app.resolve();
    await expect(page.getByRole("region", { name: "Task workspace" })).toBeVisible();
    await expect(startup).toBeHidden();
  } finally {
    face.release();
    app.resolve();
  }
});

test("uses indeterminate progress without a worker and hands over during font loading", {
  tag: "@server-changes"
}, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const face = await holdCachedUiFont(page);
  try {
    await page.goto("/notes", { waitUntil: "commit" });
    await face.requested;
    const startup = page.locator("#app-startup");
    await expect(page.locator("caffold-task-workspace")).toHaveAttribute("data-workspace-mode", "notes");
    await expect(startup).toHaveAttribute("data-phase", "ready");
    await expect(startup.locator("progress")).not.toHaveAttribute("value", /./);
    await expect(startup).toHaveCSS("transition-duration", "0s");
    await expect(startup).toBeHidden();
    await expect(startup).not.toHaveAttribute("data-font-ready", "");

    const response = page.waitForResponse((response) => response.url().endsWith(font.url));
    face.release();
    await (await response).finished();
    await expect(startup).not.toHaveAttribute("data-font-ready", "");
  } finally {
    face.release();
  }
});

test("keeps the full progress bar and file count visible until the app shell is ready", {
  tag: ["@server-changes", "@webkit"]
}, async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("caffold:settings", JSON.stringify({ uiTypefacePreset: "system" }));
    const workers = navigator.serviceWorker;
    Object.defineProperty(workers, "controller", {
      configurable: true,
      value: {
        postMessage(_message, [port]) {
          delete workers.controller;
          port.postMessage(1);
        },
      },
    });
  });
  const app = Promise.withResolvers();
  await page.route("**/assets/app.js", async (route) => {
    await app.promise;
    await route.continue();
  });

  try {
    await page.goto("/tasks", { waitUntil: "commit" });
    const startup = page.locator("#app-startup");
    const progress = startup.getByRole("progressbar", { name: "Loading Caffold" });
    await expect(progress).toBeVisible();
    await expect(progress).toHaveAttribute("max", "1");
    await expect(progress).toHaveAttribute("value", "1");
    const track = startup.locator(".startup-track");
    expect(await progress.boundingBox()).toEqual(await track.boundingBox());
    await expect(startup.getByRole("status")).toBeVisible();
    await expect(startup.locator("#startup-count")).toHaveText("1 / 1");

    app.resolve();
    await expect(page.getByRole("region", { name: "Task workspace" })).toBeVisible();
    await expect(startup).toBeHidden();
  } finally {
    app.resolve();
  }
});

test("shows a recovery message if the browser cannot load the app module", {
  tag: "@server-changes"
}, async ({ page }) => {
  await page.addInitScript(() => {
    window.workerMessages = [];
    Object.defineProperty(navigator.serviceWorker, "controller", {
      value: { postMessage: message => window.workerMessages.push(message.type) },
    });
  });
  await page.route("**/assets/app.js", (route) => route.abort());
  await page.goto("/");

  const startup = page.locator("#app-startup");
  await expect(startup).toHaveAttribute("data-phase", "failed");
  await expect(startup.getByRole("alert")).toContainText("Reload to try again");
  await expect(startup.locator(".startup-track")).toBeHidden();
  await expect(startup.locator("progress")).toBeHidden();
  expect(await page.evaluate(() => window.workerMessages)).not.toContain("caffold:startup-ready");
});

test("keeps the reload instruction when the startup locale module fails", {
  tag: "@server-changes"
}, async ({ page }) => {
  await page.route("**/assets/pages/layout.locale.js", (route) => route.abort());
  await page.goto("/");

  const startup = page.locator("#app-startup");
  await expect(startup).toHaveAttribute("data-phase", "failed");
  await expect(startup.getByRole("alert")).toHaveText("Caffold could not open. Reload to try again.");
});

async function holdCachedUiFont(page) {
  const release = Promise.withResolvers();
  const requested = Promise.withResolvers();
  await page.addInitScript(({ id, font }) => {
    localStorage.setItem("caffold:settings", JSON.stringify({ themeMode: "dark", uiTypefacePreset: id }));
    localStorage.setItem("caffold:font-faces", JSON.stringify({ [id]: [font] }));
  }, { id: fontId, font });
  await page.route(`**/api/fonts/${fontId}/faces`, (route) => route.fulfill({ json: { faces: [font] } }));
  await page.route(`**${font.url}`, async (route) => {
    requested.resolve();
    await release.promise;
    await route.fulfill({ path: fixtureFont, contentType: "font/woff2" });
  });
  return { requested: requested.promise, release: release.resolve };
}
