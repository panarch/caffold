import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import registerFixture from "../register-browser.mjs";

const fixtureRoot = fileURLToPath(new URL("./fixtures/", import.meta.url));
const fixtureRepo = resolve(fixtureRoot, "home/src");
const fixtureGitDir = resolve(fixtureRepo, ".git");
const fixtureWorktreeDir = resolve(fixtureRoot, "home/.caffold-worktrees");

export default async function globalSetup(config) {
  rmSync(fixtureGitDir, { recursive: true, force: true });
  rmSync(fixtureWorktreeDir, { recursive: true, force: true });
  execFileSync("git", ["init"], {
    cwd: fixtureRepo,
    stdio: "ignore",
  });

  // The running server already owns .caffold-data and .codex-home.
  // Only teardown can remove them without racing its startup writes.
  await registerFixture(config);
}
