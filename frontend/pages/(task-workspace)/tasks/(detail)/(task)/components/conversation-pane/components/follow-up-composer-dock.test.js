import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./follow-up-composer-dock.js");
const Dock = registry.element("caffold-task-follow-up-composer-dock");
const { ActionHints } = await import("#app/action-hints.js");
after(() => registry.restore());

test("the workspace notice takes precedence while Archive is running", () => {
  const dock = elementStandIn(Dock.prototype, {
    workspaceAccess: { mode: "readOnly", ownerTaskId: "other/task" },
    unavailableReason: "Archiving",
  });
  dock.hints = new ActionHints(dock);
  const readOnly = templateHtml(dock.render());
  assert.match(readOnly, /href="\/tasks\/other%2Ftask"/);
  assert.doesNotMatch(readOnly, /Archiving/);

  dock.workspaceAccess = { mode: "unavailable", reason: "Worktree unavailable" };
  assert.match(templateHtml(dock.render()), /role="status">Worktree unavailable<\/p>/);

  dock.workspaceAccess = { mode: "readWrite" };
  assert.match(templateHtml(dock.render()), /role="status">Archiving<\/p>/);
  dock.unavailableReason = "";
  assert.doesNotMatch(templateHtml(dock.render()), /role="status"/);
});

test("pruning keeps the mounted input, drafts, pending requests and unknown outcomes outside the six clean entries", () => {
  const composers = new Map([
    "active", "draft", "sending", "unknown", "oldest", "a", "b", "c", "d", "e", "f",
  ].map((id) => [id, { hasRestorableState: () => id === "draft" }]));
  const released = [];
  const submissions = new Map([["sending", "pending"], ["unknown", "outcomeUnknown"]]);
  const dock = elementStandIn(Dock.prototype, {
    mount: { value: { firstElementChild: composers.get("active") } },
    composers,
    submissionState: (id) => submissions.get(id) ?? null,
    dispatchEvent: (event) => released.push(event.detail.threadId),
  });
  dock.prune();
  assert.deepEqual([...dock.composers.keys()], ["active", "draft", "sending", "unknown", "a", "b", "c", "d", "e", "f"]);
  assert.deepEqual(released, ["oldest"]);

  submissions.delete("sending");
  dock.prune();
  assert.equal(dock.composers.has("sending"), false);
  assert.equal(dock.composers.has("unknown"), true);
  assert.deepEqual(released, ["oldest", "sending"]);
});

test("finishing a submission ends only its own inactive input's editing lifetime", () => {
  const ended = [];
  const released = [];
  const active = { context: { threadId: "b" } };
  const waiting = {
    context: { threadId: "a" },
    hasRestorableState: () => false,
    endEditingLifetime({ preserveOptions }) {
      ended.push(preserveOptions);
      return !preserveOptions;
    },
  };
  let pending = true;
  const dock = elementStandIn(Dock.prototype, {
    mount: { value: { firstElementChild: active } },
    composers: new Map([["a", waiting], ["b", active]]),
    submissionState: () => pending ? "pending" : null,
    dispatchEvent: (event) => released.push(event.detail.threadId),
  });
  dock.submissionFinished({ context: { threadId: "a" } });
  assert.deepEqual(ended, []);
  dock.submissionFinished(active);
  assert.deepEqual(ended, []);

  dock.submissionFinished(waiting);
  assert.deepEqual(ended, [true]);
  assert.deepEqual(released, []);
  pending = false;
  dock.submissionFinished(waiting);
  assert.deepEqual(ended, [true, false]);
  assert.deepEqual(released, ["a"]);
});
