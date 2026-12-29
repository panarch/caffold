import { defineConfig } from "@playwright/test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  viewportCoveragePattern,
  WEBKIT_PROJECT,
} from "./tests/e2e/support/project-coverage.js";
import { createRegularPlaywrightServer } from "./tests/playwright-local-server.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));

const localServer = await createRegularPlaywrightServer();

const desktopBrowser = {
  viewport: { width: 1280, height: 800 },
};

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: join(repositoryRoot, "test-results"),
  globalSetup: "./tests/e2e/global-setup.mjs",
  globalTeardown: "./tests/e2e/global-teardown.mjs",
  timeout: 30_000,
  // The suite drives one server against one fixture workspace, and that
  // workspace is mutable shared state: a Git repository the global setup
  // initializes, a Redb data directory, and managed worktrees. Running specs in
  // parallel races on all three and produces intermittent failures that look
  // unrelated to the change that caused them.
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: process.env.CI ? 1 : undefined,
  preserveOutput: "always",
  expect: {
    timeout: 7_500,
  },
  webServer: localServer.webServer,
  use: {
    baseURL: localServer.baseURL,
    storageState: join(repositoryRoot, "frontend/tests/e2e/fixtures/.caffold-data/auth/playwright.json"),
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "desktop",
      grep: viewportCoveragePattern("desktop"),
      use: desktopBrowser,
    },
    // Behavior the viewport does not change runs once, in the desktop browser,
    // split by whether server state changes during the test.
    {
      name: "server-changes",
      grep: viewportCoveragePattern("server-changes"),
      use: desktopBrowser,
    },
    {
      name: "server-steady",
      grep: viewportCoveragePattern("server-steady"),
      use: desktopBrowser,
    },
    {
      name: "foldable",
      grep: viewportCoveragePattern("foldable"),
      use: {
        viewport: { width: 933, height: 704 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: "phone",
      grep: viewportCoveragePattern("phone"),
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: WEBKIT_PROJECT,
      grep: viewportCoveragePattern(WEBKIT_PROJECT),
      use: { ...desktopBrowser, browserName: "webkit" },
    },
  ],
});
