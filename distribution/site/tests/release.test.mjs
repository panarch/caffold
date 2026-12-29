import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assemble, publish, websiteBuild } from "../release.mjs";

const tag = "v1.2.3";

function website({ sha = "a", readyFor = tag, run = {}, zip = {} } = {}) {
  const lock = { readyFor, commit: "separate capture" };
  const latest = {
    id: 10, head_sha: sha, head_repository: { full_name: "caffold/caffold-website" },
    event: "push", status: "completed", conclusion: "success",
  };
  const artifact = { id: 20, digest: "sha256:abc", expires_at: "2099-01-01", ...zip };
  const responses = new Map([
    ["commits/main", { sha }],
    [`contents/caffold.lock.json?ref=${sha}`, { content: Buffer.from(JSON.stringify(lock)).toString("base64") }],
    [`actions/workflows/website.yml/runs?branch=main&head_sha=${sha}&per_page=1`,
      { workflow_runs: [{ ...latest, ...run }, latest] }],
    [`actions/runs/${run.id ?? latest.id}/artifacts?name=website-dist`,
      zip === null ? { total_count: 0, artifacts: [] } : { total_count: 1, artifacts: [artifact] }],
  ]);
  return path => {
    const response = responses.get(path);
    assert.ok(responses.delete(path), `Unexpected or repeated read of ${path}`);
    return response;
  };
}

test("only the exact readyFor and latest successful main run qualify", () => {
  for (const readyFor of [null, "1.2.3", tag + " ", "v2.0.0"]) {
    assert.throws(() => websiteBuild(tag, website({ readyFor })), /readyFor/);
  }
  for (const run of [
    { head_repository: { full_name: "panarch/caffold-website" } },
    { head_repository: { full_name: "other/caffold-website" } },
    { head_repository: null },
    { conclusion: "failure" }, { status: "in_progress" }, { head_sha: "older" }, { event: "pull_request" },
  ]) {
    assert.throws(() => websiteBuild(tag, website({ run })), /Website CI/);
  }
});

test("each dispatch pins its artifact and a later one can accept a new build for the same tag", () => {
  const first = websiteBuild(tag, website());
  for (const zip of [null, { expired: true }, { expires_at: "2000-01-01" }, { id: null }, { digest: null }]) {
    assert.throws(() => websiteBuild(tag, website({ zip })), /website-dist/);
  }
  const next = websiteBuild(tag, website({ sha: "b", run: { id: 11 }, zip: { id: 21, digest: "sha256:def" } }));
  assert.deepEqual(first, { run: 10, artifact: 20 });
  assert.deepEqual(next, { run: 11, artifact: 21 });
});

test("a successful rerun cannot reuse an artifact from an earlier attempt", () => {
  const run = { run_attempt: 2, run_started_at: "2026-01-02" };
  const zip = { created_at: "2026-01-01" };
  assert.throws(() => websiteBuild(tag, website({ run, zip })), /website-dist/);
});

test("assembly preserves dist and adds only the product installer and headers", t => {
  const root = mkdtempSync(join(tmpdir(), "site-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "index.html"), "untouched");
  assemble("HEAD", root);
  assert.deepEqual(readdirSync(root).sort(), ["_headers", "index.html", "install.sh"]);
  assert.equal(readFileSync(join(root, "index.html"), "utf8"), "untouched");
  assert.deepEqual(readFileSync(join(root, "install.sh")), execFileSync("git", ["show", "HEAD:distribution/linux/install.sh"]));
  assert.match(readFileSync(join(root, "_headers"), "utf8"), /Cache-Control: no-cache/);
  assert.throws(() => assemble("HEAD", root), { code: "EEXIST" });
});

for (const lost of [false, true]) {
  test(`publish only once after a ${lost ? "lost" : "successful"} deploy response`, () => {
    const history = [{ id: "old", versions: [{ percentage: 100 }] }];
    const cli = (command, action, ...args) => {
      if (action === "list") return JSON.stringify(history);
      if (action === "upload") return "new";
      assert.deepEqual([command, action, ...args], ["versions", "deploy", "new@100%", "--message", "site", "--yes"]);
      history.push({ id: "new", versions: [{ percentage: 100, version_id: "new" }], annotations: { "workers/message": "site" } });
      if (lost) throw new Error("Disconnected");
    };
    if (lost) assert.throws(() => publish("site", cli), /Disconnected/);
    else publish("site", cli);
    publish("site", cli);
    assert.equal(history.length, 2);
    history.push({ ...history[0], id: "another" });
    assert.throws(() => publish("site", cli), /superseded/);
  });
}

test("a deployment change during upload blocks the traffic switch", () => {
  let active = "first";
  assert.throws(() => publish("site", (_, action) => {
    if (action === "upload") {
      active = "changed";
      return "uploaded";
    }
    assert.equal(action, "list");
    return JSON.stringify([{ id: active, versions: [{ percentage: 100 }] }]);
  }), /deployment changed/);
});
