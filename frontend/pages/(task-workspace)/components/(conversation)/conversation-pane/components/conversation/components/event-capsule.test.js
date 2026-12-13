import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./event-capsule.js");
const Capsule = registry.element("caffold-event-capsule");
const { applyDisplayLocale } = await import("#app/localization.js");
const { formatDate } = await import("#app/pages/(task-workspace)/task-format.js");
after(() => registry.restore());

function drawn(event) {
  const capsule = elementStandIn(Capsule.prototype, { event });
  const [, tone, text] = templateHtml(capsule.render()).match(
    /data-tone="(\w+)">([^<]*)<\/span>/,
  );
  return { tone, text };
}

test("a context compaction says how far it got in the reader's language", (t) => {
  const compaction = (status, summary) => ({
    type: "context_compaction",
    summary,
    payload: { status },
  });

  assert.deepEqual(
    [
      drawn(compaction("inProgress", "Compacting context")),
      drawn(compaction("completed", "Context compacted")),
      drawn(compaction("failed", "Context compaction failed")),
      drawn(compaction("declined", "Context compaction declined")),
    ],
    [
      { tone: "muted", text: "Compacting context" },
      { tone: "muted", text: "Context compacted" },
      { tone: "danger", text: "Context compaction failed" },
      { tone: "muted", text: "Context compaction declined" },
    ],
  );

  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.equal(drawn(compaction("completed", "Context compacted")).text, "컨텍스트 압축 완료");
  assert.equal(drawn(compaction("failed", "Context compaction failed")).text, "컨텍스트 압축 실패");
});

test("any other event reads as the server's summary in its tone", () => {
  assert.deepEqual(
    [
      drawn({ type: "approval_resolved", summary: "Approved by OpenAI · 12% concern" }),
      drawn({ type: "approval_requested", summary: "Approval requested" }),
      drawn({ type: "task_failed", summary: "" }),
    ],
    [
      { tone: "muted", text: "Approved by OpenAI · 12% concern" },
      { tone: "warning", text: "Approval requested" },
      { tone: "danger", text: "" },
    ],
  );
});

test("the time it was seen follows the capsule only when it is known", () => {
  const observedMs = Date.UTC(2026, 11, 11, 5, 30);
  const seen = elementStandIn(Capsule.prototype, {
    event: { type: "approval_resolved", summary: "Approved", observedMs },
  });
  const unseen = elementStandIn(Capsule.prototype, {
    event: { type: "approval_resolved", summary: "Approved" },
  });

  assert.ok(templateHtml(seen.render()).includes(`<time>${formatDate(observedMs)}</time>`));
  assert.doesNotMatch(templateHtml(unseen.render()), /<time>/);
  assert.equal(templateHtml(elementStandIn(Capsule.prototype, { event: null }).render()), "");
});
