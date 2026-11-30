import assert from "node:assert/strict";
import test, { after } from "node:test";
import { installCustomElementUnitRegistry } from "../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./model-picker.js");
const ModelPicker = registry.element("caffold-task-model-picker");
after(() => registry.restore());

test("browsing a same-named model on another agent keeps only the original choice selected", () => {
  const picker = Object.assign(new ModelPicker(), { performUpdate() {} });
  const selected = {
    provider: "codex", model: "shared", displayName: "Codex Shared",
    supportedReasoningEfforts: [], speeds: [],
  };
  const other = { ...selected, provider: "claude", displayName: "Claude Shared" };
  picker.setSnapshot({
    providers: ["codex", "claude"], offered: [selected, other], selected,
    effort: "", speed: "default", provider: "", unavailableReason: "",
    showLoading: false, locked: false, lockedReason: "", placement: "below",
  });
  const initial = templateHtml(picker.render());
  assert.match(initial, /data-provider="codex"\s+data-model="shared"\s+aria-pressed="true"/);
  assert.doesNotMatch(initial, /data-provider="claude"\s+data-model="shared"/);

  picker.browseProvider("claude");
  const browsed = templateHtml(picker.render());
  assert.match(browsed, /data-provider="claude"\s+data-model="shared"\s+aria-pressed="false"/);
  assert.doesNotMatch(browsed, /data-provider="codex"\s+data-model="shared"/);
});
