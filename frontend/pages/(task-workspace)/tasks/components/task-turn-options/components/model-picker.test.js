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
    agents: [answered("codex"), answered("claude")], browse: "codex",
    offered: [selected, other], selected,
    effort: "", speed: "default", provider: "", unavailableReason: "",
    noAgentInstalled: false, showLoading: false, locked: false,
    lockedReason: "", placement: "below",
  });
  const initial = templateHtml(picker.render());
  assert.match(initial, /data-provider="codex"\s+data-model="shared"\s+aria-pressed="true"/);
  assert.doesNotMatch(initial, /data-provider="claude"\s+data-model="shared"/);

  picker.browseProvider("claude");
  const browsed = templateHtml(picker.render());
  assert.match(browsed, /data-provider="claude"\s+data-model="shared"\s+aria-pressed="false"/);
  assert.doesNotMatch(browsed, /data-provider="codex"\s+data-model="shared"/);
});

test("an agent still answering says so in its models' place", () => {
  const picker = mountPicker({
    agents: [answered("codex"), { provider: "copilot", state: "pending", reason: "" }],
  });

  picker.browseProvider("copilot");
  const markup = templateHtml(picker.render());

  assert.match(markup, /<caffold-loading-text\s*>Loading models...<\/caffold-loading-text\s*>/);
  assert.doesNotMatch(markup, /is-unavailable/);
  assert.doesNotMatch(markup, /data-provider="copilot"\s+data-model=/);
});

test("an agent whose models could not be read keeps its place in red with its reason and the way to its Settings", () => {
  const reason = "Copilot CLI did not answer in time.";
  const picker = mountPicker({
    agents: [answered("codex"), { provider: "copilot", state: "failed", reason }],
  });
  const listed = templateHtml(picker.render()).replace(/\s+/g, " ");

  assert.match(
    listed,
    /class="task-model-option task-provider-option is-unavailable" title="Models could not be loaded\. Copilot CLI did not answer in time\." data-turn-options-action="browse-provider" data-provider="copilot"/,
  );
  assert.match(listed, /class="task-model-option task-provider-option"[^>]*data-provider="codex"/);

  picker.browseProvider("copilot");
  const browsed = templateHtml(picker.render()).replace(/\s+/g, " ");
  assert.match(
    browsed,
    /<p class="task-model-note">Models could not be loaded\. Copilot CLI did not answer in time\.<\/p>/,
  );
  assert.doesNotMatch(browsed, /Reload the page/);
  assert.match(
    browsed,
    /class="task-model-action-button" data-turn-options-action="settings" data-provider="copilot"[^>]*>.*<span>Open GitHub Copilot settings<\/span><\/button>/,
  );
});

test("a menu with no agent installed says so and offers the first page of Settings", () => {
  const picker = mountPicker({
    agents: [],
    noAgentInstalled: true,
    unavailableReason: "No agent is installed.",
  });
  const markup = templateHtml(picker.render()).replace(/\s+/g, " ");

  assert.match(markup, /<p class="task-model-note">No agent is installed\.<\/p>/);
  assert.doesNotMatch(markup, /Reload the page/);
  assert.match(
    markup,
    /data-turn-options-action="settings" data-provider=""[^>]*>.*<span>Open Settings<\/span><\/button>/,
  );
});

test("the way to Settings asks for the agent it names", () => {
  const picker = mountPicker({
    agents: [answered("codex"), { provider: "grok", state: "failed", reason: "grok is too old." }],
  });
  const intents = [];
  picker.dispatchEvent = (event) => intents.push(event.detail);
  const button = {
    closest: () => button,
    dataset: { turnOptionsAction: "settings", provider: "grok" },
  };
  picker.renderRoot = { contains: () => true };
  globalThis.Element ??= class {};
  Object.setPrototypeOf(button, globalThis.Element.prototype);

  picker.handleClick({ target: button });

  assert.deepEqual(intents, [{ type: "settings", provider: "grok" }]);
});

test("the menu opens on the agent it is told to", () => {
  const picker = mountPicker({
    agents: [answered("codex"), answered("claude")],
    browse: "claude",
  });

  assert.match(
    templateHtml(picker.render()),
    /data-provider="claude"\s+aria-pressed="true"/,
  );
});

function answered(provider) {
  return { provider, state: "answered", reason: "" };
}

function mountPicker(snapshot) {
  const picker = Object.assign(new ModelPicker(), { performUpdate() {} });
  picker.setSnapshot({
    offered: [{
      provider: "codex", model: "gpt-6-astra", displayName: "GPT-6-Astra",
      supportedReasoningEfforts: [], speeds: [],
    }],
    browse: "", selected: null, effort: "", speed: "default", provider: "",
    unavailableReason: "", noAgentInstalled: false, showLoading: false,
    locked: false, lockedReason: "", placement: "below",
    ...snapshot,
  });
  return picker;
}
