import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const read = (name) => readFileSync(new URL(name, root), "utf8");

test("the board loads the tested MSAGL distribution only when routing", () => {
  const source = read("pages/(task-workspace)/bots/(detail)/board/routing.ts");
  const version = JSON.parse(read("package.json")).devDependencies["@msagl/core"];
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.ok(source.includes(`https://cdn.jsdelivr.net/npm/@msagl/core@${version}/dist.min.js`));
  assert.equal(JSON.parse(read("node_modules/@msagl/core/package.json")).version, version);
  assert.ok(!read("service-worker.ts").includes("@msagl/"));
});

function luminance(hex) {
  const [r, g, b] = hex.match(/../g).map((channel) => {
    const c = Number.parseInt(channel, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test("each of the 20 label colors keeps readable text in both palettes", () => {
  const tokens = new Map();
  for (const [, name, value] of read("styles.css").matchAll(
    /--board-label-([a-z]+-(?:fg|bg)):\s*#([0-9a-f]{6});/gi,
  )) {
    if (!tokens.has(name)) tokens.set(name, []);
    tokens.get(name).push(luminance(value));
  }

  assert.equal(tokens.size, 40);
  for (const [name, fg] of tokens) {
    if (!name.endsWith("-fg")) continue;
    const bg = tokens.get(name.replace(/-fg$/, "-bg"));
    assert.equal(fg.length, 2);
    assert.equal(bg.length, 2);
    for (const i of [0, 1]) {
      const ratio = (Math.max(fg[i], bg[i]) + 0.05) / (Math.min(fg[i], bg[i]) + 0.05);
      assert.ok(ratio >= 4.5, `${name} combination ${i} has contrast ${ratio}`);
    }
  }
});
