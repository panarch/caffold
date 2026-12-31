import {
  PLAYWRIGHT_SERVER_HOST,
  parsePlaywrightServerPort,
  playwrightServerOrigin,
  selectPlaywrightServerPort,
} from "./playwright-server-port.mjs";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const fakeCodexBin = fileURLToPath(
  new URL("../../caffold/tests/fixtures/fake-codex", import.meta.url),
);
// Caffold writes Codex's daemon settings before each daemon command; keep
// them out of the developer's own Codex home.
const fixtureCodexHome = fileURLToPath(
  new URL("./e2e/fixtures/.codex-home", import.meta.url),
);

async function selectInvocationPort({
  environment,
  overrideVariable,
  selectedVariable,
}) {
  const selected = environment[selectedVariable];
  if (selected !== undefined) {
    return parsePlaywrightServerPort(selected, selectedVariable);
  }

  const port = await selectPlaywrightServerPort(
    overrideVariable,
    environment,
  );
  environment[selectedVariable] = String(port);
  return port;
}

export async function createRegularPlaywrightServer(
  environment = process.env,
) {
  const port = await selectInvocationPort({
    environment,
    overrideVariable: "CAFFOLD_E2E_PORT",
    selectedVariable: "CAFFOLD_E2E_SELECTED_PORT",
  });
  const baseURL = playwrightServerOrigin(port);
  return {
    baseURL,
    webServer: {
      command: `cargo run -p caffold -- serve --host ${PLAYWRIGHT_SERVER_HOST} --port ${port} --root frontend/tests/e2e/fixtures/home --data-dir frontend/tests/e2e/fixtures/.caffold-data --worktree-root frontend/tests/e2e/fixtures/home/.caffold-worktrees`,
      cwd: repositoryRoot,
      url: `${baseURL}/api/health`,
      env: {
        ...environment,
        CAFFOLD_CODEX_BIN: fakeCodexBin,
        // The real Muse CLI can reach the user's shared daemon and keychain.
        // Browser cases supply their own catalog and settings fixtures.
        CAFFOLD_GOOSE_BIN: fileURLToPath(new URL("./e2e/fixtures/no-goose-installed", import.meta.url)),
        CAFFOLD_MUSE_BIN: fileURLToPath(new URL("./e2e/fixtures/no-muse-installed", import.meta.url)),
        CODEX_HOME: fixtureCodexHome,
        // The suite never depends on what GitHub has published: the server's
        // release check reaches a closed port and reports that it could not
        // check. Specs that show an update answer `/api/caffold/update`.
        CAFFOLD_LATEST_RELEASE_URL: "http://127.0.0.1:9/",
        // Terminals start `$SHELL -l`; a plain shell keeps them independent of
        // the developer's own shell profile.
        SHELL: "/bin/sh",
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  };
}

export async function createLivePlaywrightServer({
  codexBin,
  environment = process.env,
  execPath = process.execPath,
  runtimeRoot,
  serverScript,
}) {
  const port = await selectInvocationPort({
    environment,
    overrideVariable: "CAFFOLD_LIVE_PORT",
    selectedVariable: "CAFFOLD_LIVE_SELECTED_PORT",
  });
  const baseURL = playwrightServerOrigin(port);
  return {
    baseURL,
    webServer: {
      command: `${JSON.stringify(execPath)} ${JSON.stringify(serverScript)}`,
      cwd: repositoryRoot,
      url: `${baseURL}/api/health`,
      env: {
        ...environment,
        CAFFOLD_CODEX_BIN: codexBin,
        // The agent can be live without asking GitHub about Caffold releases.
        CAFFOLD_LATEST_RELEASE_URL: "http://127.0.0.1:9/",
        CAFFOLD_LIVE_PORT: String(port),
        CAFFOLD_LIVE_RUNTIME_ROOT: runtimeRoot,
      },
      gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: "pipe",
      stderr: "pipe",
    },
  };
}
