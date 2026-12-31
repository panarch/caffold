import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const workflow = readFileSync(
  new URL("../../.github/workflows/cleanup-closed-pr-caches.yml", import.meta.url),
  "utf8",
);

test("only same-repository PR closures run cleanup with Actions write access and no checkout", () => {
  assert.match(workflow, /^on:\n  pull_request:\n    types: \[closed\]\n\npermissions:/m);
  assert.match(workflow, /^permissions:\n  actions: write\n\njobs:/m);
  assert.deepEqual(workflow.match(/^ +(?:- +)?if:.*$/gm), [
    "    if: github.event.pull_request.head.repo.full_name == github.repository",
  ]);
  assert.doesNotMatch(workflow, /^ +(?:- +)?(?:uses|permissions|continue-on-error):/m);
  assert.equal(workflow.match(/^ +(?:- +)?run:/gm)?.length, 1);
  assert.deepEqual(workflow.match(/\$\{\{.*?\}\}/g), ["${{ github.token }}"]);
});

for (const merged of [true, false]) {
  test(`a ${merged ? "merged" : "closed, unmerged"} PR targets only its merge ref`, (t) => {
    const result = cleanup(t, { number: 42, merged });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trimEnd().split("\n"), [
      "cache", "delete", "--repo", "owner/base",
      "--ref", "refs/pull/42/merge", "--all", "--succeed-on-no-caches",
    ]);
  });
}

test("missing or invalid PR numbers never reach gh", (t) => {
  for (const number of [undefined, null, 0, -1, 1.5, true, "42", "1/merge", "$(echo 42)", [42]]) {
    const result = cleanup(t, { number });
    assert.equal(result.status, 1, JSON.stringify(number));
    assert.equal(result.stdout, "");
  }
});

test("gh errors fail the step without retrying with a wider scope", (t) => {
  const result = cleanup(t, { number: 7 }, 4);
  assert.equal(result.status, 4);
  assert.deepEqual(result.stdout.match(/^delete$/gm), ["delete"]);
  assert.match(result.stdout, /^refs\/pull\/7\/merge$/m);
});

function cleanup(t, pullRequest, status = 0) {
  const cwd = mkdtempSync(join(tmpdir(), "caffold cache "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const event = join(cwd, "event.json");
  const head = { ref: "$(exit 1)", repo: { full_name: "owner/base" } };
  writeFileSync(event, JSON.stringify({ action: "closed", pull_request: { head, ...pullRequest } }));

  const script = workflow.split("run: |\n")[1].replace(/^          /gm, "");
  const mock = 'gh() { printf "%s\\n" "$@"; return "$GH_STATUS"; }';
  return spawnSync("bash", ["-eo", "pipefail", "-c", `${mock}\n${script}`], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GITHUB_EVENT_PATH: event,
      GITHUB_REF: "refs/heads/main",
      GITHUB_REPOSITORY: "owner/base",
      GH_STATUS: String(status),
    },
  });
}
