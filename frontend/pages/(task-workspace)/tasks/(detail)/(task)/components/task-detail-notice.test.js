import assert from "node:assert/strict";
import test, { after } from "node:test";
import { installCustomElementUnitRegistry } from "../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./task-detail-notice.js");
const Notice = registry.element("caffold-task-detail-notice");
const { ActionHints } = await import("#app/action-hints.js");
after(() => registry.restore());

test("an unselected Task asks for a selection", () => {
  assert.equal(draw(null), "");
  assert.match(draw({ kind: "select-task" }), /Select a task\./);
});

test("a domain shows its loading phrase and then the diagnostic in its own panel", () => {
  const loading = draw({ kind: "domain-loading", domain: "git" });
  assert.match(loading, /aria-label="Git"><header><h2>Git<\/h2>/);
  assert.match(loading, /<caffold-loading-text>Loading Task context\.\.\.<\/caffold-loading-text>/);
  assert.doesNotMatch(loading, /role="(?:status|alert)"|<button/);

  const failed = draw({ kind: "load-error", domain: "github", error: new Error("Unavailable") });
  assert.match(failed, /aria-label="GitHub"><header><h2>GitHub<\/h2>/);
  assert.match(failed, /role="alert"><p>Unavailable<\/p>/);
  assert.match(failed, />Retry<\/button>/);
  assert.doesNotMatch(failed, /<caffold-loading-text/);
});

test("an interrupted Archive has priority and shows the owner's progress and last failure", () => {
  const notice = {
    kind: "load-error", domain: null, hasMissingSection: true, archiving: false,
    error: { code: "managed_worktree_archive_incomplete", message: "Finish archiving",
      allowedActions: ["retry", "deleteTask", "archiveTask"] },
  };

  const ready = draw(notice);
  assert.match(ready, /role="alert"><p>Task archive is incomplete\.<\/p>/);
  assert.match(ready, />Archive task<\/button>/);
  assert.doesNotMatch(ready, /Reconnect Section folder|Delete task|Retry/);

  const busy = draw({ ...notice, archiving: true });
  assert.match(busy, /\?disabled="true"[^>]*><span class="sr-only"><\/span>Archiving\.\.\.<\/button>/);

  const refused = draw({ ...notice, archiveError: "Could not save the Task" });
  assert.match(refused, /\?disabled="false"[^>]*><span class="sr-only"><\/span>Archive task<\/button>/);
  assert.match(refused, />Could not save the Task<\/p>/);
});

test("a missing Section offers reconnection unless the individual worktree is missing", () => {
  const notice = {
    kind: "load-error", hasMissingSection: true,
    error: { code: "managed_worktree_unavailable", message: "Folder unavailable",
      allowedActions: ["deleteTask", "retry"] },
  };

  const section = draw(notice);
  assert.match(section, />Reconnect Section folder<\/button>/);
  assert.doesNotMatch(section, />Delete task<\/button>/);

  const worktree = draw({ ...notice, error: { ...notice.error, code: "managed_worktree_missing" } });
  assert.match(worktree, /The task worktree is unavailable\./);
  assert.match(worktree, />Delete task<\/button>/);
  assert.doesNotMatch(worktree, />Reconnect Section folder<\/button>|>Retry<\/button>/);
});

test("Retry follows the server's explicit actions and defaults only for an unspecified list", () => {
  const retry = draw({ kind: "load-error", error: { allowedActions: ["retry"] } });
  assert.match(retry, />Retry<\/button>/);

  const transient = draw({ kind: "load-error", error: new Error("Provider unavailable") });
  assert.match(transient, /Task details are temporarily unavailable\./);
  assert.match(transient, />Provider unavailable<\/p>/);
  assert.match(transient, />Retry<\/button>/);

  const unavailable = draw({ kind: "load-error", error: { allowedActions: [] } });
  assert.doesNotMatch(unavailable, /<button/);
});

function draw(snapshot) {
  const notice = Object.create(Notice.prototype, { snapshot: { value: snapshot } });
  notice.hints = new ActionHints(notice);
  return templateHtml(notice.render()).replace(/\s+/g, " ").replaceAll("> <", "><").trim();
}
