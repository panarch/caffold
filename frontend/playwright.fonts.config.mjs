import { defineConfig } from "@playwright/test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLivePlaywrightServer } from "./tests/playwright-local-server.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const runtimeRoot = join(repositoryRoot, "target", `upstream-fonts-${process.pid}`);
const { baseURL, webServer } = await createLivePlaywrightServer({
  runtimeRoot,
  serverScript: fileURLToPath(new URL("./tests/live/caffold-live-server.mjs", import.meta.url)),
  codexBin: join(repositoryRoot, "caffold/tests/fixtures/fake-codex"),
});

export default defineConfig({
  testDir: "./tests/upstream",
  outputDir: join(repositoryRoot, "target", "upstream-font-results"),
  globalSetup: "./tests/register-browser.mjs",
  use: {
    baseURL,
    storageState: join(runtimeRoot, "data/auth/playwright.json"),
    viewport: { width: 1280, height: 800 },
  },
  webServer: { ...webServer, env: { ...webServer.env, CODEX_HOME: join(runtimeRoot, "codex") } },
  timeout: 240_000,
  workers: 1,
});
