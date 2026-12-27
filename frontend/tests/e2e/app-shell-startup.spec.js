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
