import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
const previousElement = globalThis.Element;
const previousDocument = globalThis.document;
globalThis.Element = globalThis.HTMLElement;
globalThis.document = { ...previousDocument, activeElement: null };
await import("./turn-options.js");
const TurnOptions = registry.element("caffold-turn-options");
const turnOptions = TurnOptions.prototype;
after(() => {
  restoreGlobal("Element", previousElement);
  restoreGlobal("document", previousDocument);
  registry.restore();
});

// The lists below keep the shape the agents answer with: Codex offers modes
// that do not depend on the model, only some Claude models may decide for
// themselves, and Grok fixes its mode when the conversation starts.
// Codex names its faster tiers, and only some models have the fastest one;
// Claude's fast mode carries Caffold's name for it.
const CODEX_FAST = { id: "priority", name: "Fast", description: "2x speed" };
const CODEX_ULTRAFAST = {
  id: "ultrafast",
  name: "Ultrafast",
  description: "The fastest available responses",
};
const CLAUDE_FAST = { id: "fast", name: "Fast", description: null };

// Every agent is asked for its models on its own request, in this order.
const AGENTS = ["codex", "claude", "grok", "antigravity", "copilot", "muse", "goose"];

const CATALOG = {
  models: [
    {
      provider: "codex",
      model: "gpt-6-astra",
      displayName: "GPT-6-Astra",
      isDefault: true,
      defaultEffort: "medium",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      speeds: [CODEX_FAST],
    },
    {
      provider: "codex",
      model: "gpt-5.6-sol",
      displayName: "GPT-5.6-Sol",
      isDefault: false,
      defaultEffort: "low",
      efforts: ["low", "medium", "high", "xhigh"],
      speeds: [CODEX_FAST, CODEX_ULTRAFAST],
    },
    {
      provider: "claude",
      model: "opus[1m]",
      displayName: "Opus",
      isDefault: false,
      defaultEffort: null,
      efforts: ["low", "medium", "high", "xhigh", "max"],
      speeds: [CLAUDE_FAST],
    },
    {
      provider: "claude",
      model: "haiku",
      displayName: "Haiku",
      isDefault: false,
      defaultEffort: null,
      efforts: [],
      speeds: [],
    },
    {
      provider: "grok",
      model: "grok-4.6",
      displayName: "Grok 4.6",
      isDefault: true,
      defaultEffort: "xhigh",
      efforts: ["low", "medium", "high", "xhigh"],
      speeds: [],
    },
  ],
  unavailable: [],
};

const CODEX_MODES = {
  defaultMode: "approveForMe",
  fixedWhenConversationStarts: false,
  options: [
    {
      mode: "askForApproval",
      label: "Ask for approval",
      description: "Work in the workspace and ask before crossing its boundary.",
      allowed: true,
      dangerous: false,
    },
    {
      mode: "approveForMe",
      label: "Approve for me",
      description: "Keep the workspace boundary and review eligible requests automatically.",
      allowed: true,
      dangerous: false,
    },
    {
      mode: "fullAccess",
      label: "Full access",
      description: "Run without sandbox restrictions or approval prompts.",
      allowed: true,
      dangerous: true,
    },
  ],
};

function claudeModes(model) {
  const auto = model !== "haiku";
  return {
    defaultMode: auto ? "auto" : "default",
    fixedWhenConversationStarts: false,
    options: [
      {
        mode: "auto",
        label: "Automatic",
        description: "The model decides what needs asking about, and asks only for that.",
        allowed: auto,
        ...(auto
          ? {}
          : { unavailableReason: "This model cannot decide permissions for itself." }),
        dangerous: false,
      },
      {
        mode: "default",
        label: "Ask each time",
        description: "Stops for permission before every tool call it is not sure about.",
        allowed: true,
        dangerous: false,
      },
      {
        mode: "acceptEdits",
        label: "Accept edits",
        description: "Edits files without asking.",
        allowed: true,
        dangerous: false,
      },
      {
        mode: "plan",
        label: "Plan only",
        description: "Reads and reasons, and changes nothing until you accept a plan.",
        allowed: true,
        dangerous: false,
      },
      {
        mode: "bypassPermissions",
        label: "Full access",
        description: "Never asks.",
        allowed: true,
        dangerous: true,
      },
    ],
  };
}

const GROK_MODES = {
  defaultMode: "ask",
  fixedWhenConversationStarts: true,
  options: [
    {
      mode: "ask",
      label: "Ask first",
      description: "Grok asks before anything its own policy does not already allow.",
      allowed: true,
      dangerous: false,
    },
    {
      mode: "autoMode",
      label: "Grok decides",
      description: "Grok decides what to allow, and asks nobody.",
      allowed: true,
      dangerous: false,
    },
    {
      mode: "yoloMode",
      label: "Allow all",
      description: "Every tool call runs. Grok does not ask.",
      allowed: true,
      dangerous: true,
    },
  ],
};

const GROK_FIXED =
  "Grok fixes the permission mode when the conversation starts; start a new Task to change it.";

// A model the agents start offering after the first list, as an account
// switch or an agent update brings one.
const NEW_CODEX_MODEL = {
  provider: "codex",
  model: "gpt-7-nova",
  displayName: "GPT-7-Nova",
  isDefault: false,
  defaultEffort: "medium",
  efforts: ["low", "medium", "high"],
  speeds: [],
};

const CODEX_SIGN_IN_REQUIRED =
  "Codex is ready to connect, but authentication is required.";

const SHARED_NAME_CATALOG = {
  models: [
    {
      provider: "codex",
      model: "shared",
      displayName: "Codex Shared",
      isDefault: true,
      defaultEffort: "low",
      efforts: ["low", "high"],
      speeds: [CODEX_FAST],
    },
    {
      provider: "claude",
      model: "shared",
      displayName: "Claude Shared",
      defaultEffort: "low",
      efforts: ["low", "high"],
      speeds: [CLAUDE_FAST],
    },
  ],
  unavailable: [],
};

test("locks only the approval picker when the conversation exists and the catalog fixes the mode", async (t) => {
  const { element, server } = mount({
    provider: "grok",
    initialSelection: { model: "grok-4.6", permissionMode: "ask" },
  });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);

  const { model, permission } = drawing(element);
  assert.equal(model.disabled, false);
  assert.equal(permission.disabled, true);
  assert.equal(permission.title, GROK_FIXED);
});

test("keeps the approval picker editable on a new Task even when the catalog would fix the mode later", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  element.selectModel("grok-4.6", "grok");
  await answerModes(server);

  const { permission } = drawing(element);
  assert.equal(permission.disabled, false);
  assert.equal(permission.title, "Ask first");
});

test("prefers the conversation-start lock copy over the active-turn lock on a fixed approval picker", async (t) => {
  const { element, server } = mount({
    provider: "grok",
    locked: true,
    initialSelection: { model: "grok-4.6", permissionMode: "ask" },
  });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);

  const { model, permission } = drawing(element);
  assert.equal(model.disabled, true);
  assert.equal(
    model.title,
    "Model, reasoning, and speed can be changed after the active turn finishes.",
  );
  assert.equal(permission.disabled, true);
  assert.equal(permission.title, GROK_FIXED);
});

test("gives the owner's reason on both locked pickers when it has one", async (t) => {
  const reason = "Unavailable while the Task is archiving.";
  const { element, server } = mount({ locked: true, lockedReason: reason });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);

  const held = drawing(element);
  assert.equal(held.model.disabled, true);
  assert.equal(held.model.title, reason);
  assert.equal(held.permission.disabled, true);
  assert.equal(held.permission.title, reason);

  element.setContext({ cwd: "src", locked: true });
  const locked = drawing(element);
  assert.equal(
    locked.model.title,
    "Model, reasoning, and speed can be changed after the active turn finishes.",
  );
  assert.equal(
    locked.permission.title,
    "Approval mode can be changed after the active turn finishes.",
  );
});

test("does not change approval mode after the catalog has fixed it", async (t) => {
  const { element, server } = mount({
    provider: "grok",
    initialSelection: { model: "grok-4.6", permissionMode: "ask" },
  });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);

  element.handlePermissionSelect({ detail: "yoloMode" });
  assert.equal(element.snapshot().permissionMode, "ask");
  assert.equal(element.snapshot().permissionExplicit, false);
});

test("asks for the approval list again when Caffold's own reviewer becomes available", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  const askedOnce = server.permissions().length;

  // Nothing about the chosen model changed, so only forgetting the answered
  // list can ask again — the mode is withheld on what is held.
  element.forgetPermissionList();
  await drain();

  assert.equal(server.permissions().length, askedOnce + 1);
});

test("holds one answered approval list while nothing has changed", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  const askedOnce = server.permissions().length;

  element.requestPermissionList();
  await drain();

  assert.equal(server.permissions().length, askedOnce);
});

test("a pick for Caffold's own mode survives the list being asked again", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  const offering = {
    ...CODEX_MODES,
    options: [
      ...CODEX_MODES.options,
      {
        mode: "caffold:decides",
        label: "Caffold decides",
        description: "Asks about everything.",
        allowed: true,
        dangerous: false,
      },
    ],
  };
  answer(server.permissions().at(-1), offering);
  await drain();

  element.handlePermissionSelect({ detail: "caffold:decides" });
  assert.equal(element.snapshot().permissionMode, "caffold:decides");

  // Saving approval model settings asks for the list again; a person's pick is theirs
  // across that, not something the new answer replaces.
  element.forgetPermissionList();
  await drain();
  answer(server.permissions().at(-1), offering);
  await drain();

  assert.equal(element.snapshot().permissionMode, "caffold:decides");
  assert.equal(element.snapshot().permissionExplicit, true);
});

test("marks only the selected model and permission options as the popover autofocus", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server, SHARED_NAME_CATALOG);
  await answerModes(server);

  const models = menuMarkup(element, "model");
  assert.match(
    models,
    /data-provider="codex"[\s\S]*?aria-pressed="true" \?autofocus="true"/,
  );
  assert.equal(models.match(/\?autofocus="true"/g).length, 1);

  const permissions = menuMarkup(element, "permission");
  assert.match(
    permissions,
    /data-permission-mode="approveForMe"[\s\S]*?aria-pressed="true" \?autofocus="true"/,
  );
  assert.equal(permissions.match(/\?autofocus="true"/g).length, 1);
});

test("browsing a provider leaves the chosen model and its settings untouched", async (t) => {
  const { element, events, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  const snapshot = element.snapshot();
  const announced = events.length;

  element.modelPicker.value.browseProvider("claude");
  assert.match(menuMarkup(element, "model"), /data-model="haiku"/);
  assert.deepEqual(element.snapshot(), snapshot);
  assert.equal(events.length, announced);
  assert.deepEqual(server.asked(), ["codex/gpt-6-astra"]);

  element.modelPicker.value.browseProvider("unavailable");
  assert.match(menuMarkup(element, "model"), /data-model="haiku"/);
});

test("a new model uses its own default even when effort names and speed overlap", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server, SHARED_NAME_CATALOG);

  element.selectEffort("high");
  element.selectSpeed("priority");
  element.selectModel("shared", "claude");
  assert.deepEqual(
    [element.selectedModel().provider, element.selectedEffort(), element.selectedSpeed()],
    ["claude", "low", "default"],
  );
  assert.match(menuMarkup(element, "model"), /Claude Shared/);

  element.selectEffort("high");
  element.selectSpeed("fast");
  element.selectModel("shared", "claude");
  assert.deepEqual(
    [element.selectedEffort(), element.selectedSpeed()],
    ["high", "fast"],
    "picking the same model again keeps what was set on it",
  );
});

test("only a direct choice in an idle conversation requests a single setting", async (t) => {
  const { element, server } = mount({
    immediate: true, provider: "claude", taskId: "bot",
    initialSelection: { model: "opus[1m]", permissionMode: "default", speed: "default" },
  });
  t.after(() => server.restore());
  const changes = [];
  element.dispatchEvent = (event) => {
    if (event.type === "caffold:turn-options-setting") changes.push(event.detail);
    return true;
  };
  await answerModels(server, CATALOG);
  await answerModes(server);
  const before = element.snapshot();
  assert.equal(before.effort, "");
  element.selectModel("opus[1m]", "claude");
  element.selectModel("gpt-6-astra", "codex");
  assert.deepEqual(changes, []);
  element.selectModel("haiku", "claude");
  element.selectSpeed("fast");
  element.selectEffort("max");
  element.handlePermissionSelect({ detail: "acceptEdits" });
  assert.deepEqual(changes, [
    { field: "model", value: "haiku" },
    { field: "speed", value: "fast" },
    { field: "effort", value: "max" },
    { field: "permissionMode", value: "acceptEdits" },
  ]);
  assert.deepEqual(element.snapshot(), before);
  element.setContext({ locked: true });
  element.handleModelIntent({ detail: { type: "effort", effort: "low" } });
  element.handlePermissionSelect({ detail: "auto" });
  assert.equal(changes.length, 4);
  element.setContext({ initialSelection: { model: "removed" } });
  await answerModels(server, CATALOG);
  assert.equal(element.selectedModel(), null);
  assert.equal(element.readyForSubmission(), false);
  assert.equal(changes.length, 4);
});

test("a Task's provider boundary rejects browsing and choosing other agents", async (t) => {
  const { element, server } = mount({ provider: "codex" });
  t.after(() => server.restore());
  await answerModels(server, SHARED_NAME_CATALOG);
  const snapshot = element.snapshot();

  element.modelPicker.value.browseProvider("claude");
  element.selectModel("shared", "claude");
  assert.deepEqual(element.snapshot(), snapshot);
  assert.doesNotMatch(menuMarkup(element, "model"), /Claude Shared/);
  assert.deepEqual(server.asked(), ["codex/shared"]);
});

test("handoff browsing shows guidance without changing the Task's model or permissions", async (t) => {
  const { element, events, server } = mount({ provider: "codex", allowHandoff: true });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  const before = element.submissionOptions();
  const announced = events.length;

  element.modelPicker.value.browseProvider("claude");
  const menu = menuMarkup(element, "model");
  assert.match(menu, /Continue with Claude/);
  assert.match(menu, /reads this conversation and the current files/);
  assert.doesNotMatch(menu, /data-turn-options-action="select-model"/);
  assert.doesNotMatch(menu, /Continue with Claude(?:…|\.\.\.)/);

  element.selectModel("haiku", "claude");
  assert.deepEqual(element.submissionOptions(), before);
  assert.equal(events.length, announced);
  assert.deepEqual(server.asked(), ["codex/gpt-6-astra"]);

  element.modelPicker.value.browseProvider("codex");
  assert.match(menuMarkup(element, "model"), /data-turn-options-action="select-model"/);
  assert.doesNotMatch(menuMarkup(element, "model"), /data-turn-options-action="handoff"/);
});

test("handoff emits the target and focus owner only when the Task can hand off", async (t) => {
  const { element, server } = mount({ provider: "codex", allowHandoff: true });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  const opener = {};
  const intents = [];
  element.dispatchEvent = event => { if (event.type === "caffold:turn-options-handoff") intents.push(event); return true; };

  element.handleModelIntent({ detail: { type: "handoff", provider: "codex", opener } });
  element.handleModelIntent({ detail: { type: "handoff", provider: "missing", opener } });
  assert.equal(intents.length, 0);

  element.handleModelIntent({ detail: { type: "handoff", provider: "claude", opener } });
  assert.equal(intents.length, 1);
  assert.deepEqual(intents[0].detail, { provider: "claude", opener });
  assert.equal(intents[0].bubbles, true);
  assert.equal(intents[0].composed, true);

  element.setContext({ locked: true });
  element.handleModelIntent({ detail: { type: "handoff", provider: "grok", opener } });
  element.setContext({ locked: false, allowHandoff: false });
  element.handleModelIntent({ detail: { type: "handoff", provider: "grok", opener } });
  element.setContext({ provider: "", allowHandoff: true });
  element.handleModelIntent({ detail: { type: "handoff", provider: "grok", opener } });
  assert.equal(intents.length, 1);
});

test("a new Task can prefer an agent without fixing its conversation-start permissions", async (t) => {
  const { element, server } = mount({ initialSelection: { provider: "grok" } });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  assert.equal(element.submissionOptions().provider, "grok");
  assert.equal(element.submissionOptions().model, "grok-4.6");
  assert.equal(drawing(element).permission.disabled, false);
  assert.deepEqual(server.asked(), ["grok/grok-4.6"]);

  element.handlePermissionSelect({ detail: "autoMode" });
  assert.equal(element.submissionOptions().permissionMode, "autoMode");

  element.selectModel("gpt-6-astra", "codex");
  await answerModes(server);
  assert.equal(element.submissionOptions().provider, "codex");
  assert.equal(drawing(element).permission.disabled, false);
});

test("initial agent preference identifies a shared model name and changes on reset", async (t) => {
  const { element, server } = mount({ initialSelection: { provider: "claude", model: "shared", effort: "high" } });
  t.after(() => server.restore());
  await answerModels(server, SHARED_NAME_CATALOG);
  assert.equal(element.submissionOptions().provider, "claude");
  assert.equal(element.submissionOptions().effort, "high");

  element.reset({ initialSelection: { provider: "codex", model: "shared" } });
  assert.equal(element.submissionOptions().provider, "codex");
  assert.equal(element.submissionOptions().effort, "low");
});

test("an effort must be offered even when an unavailable default is supplied", async (t) => {
  const { element, server } = mount({
    initialSelection: { model: "gpt-test", effort: "missing" },
  });
  t.after(() => server.restore());
  await answerModels(server, {
    models: [
      {
        provider: "codex",
        model: "gpt-test",
        displayName: "GPT Test",
        isDefault: true,
        defaultEffort: "missing",
        efforts: ["low", "high"],
        speeds: [],
      },
      { provider: "codex", model: "plain", displayName: "Plain", efforts: [], speeds: [] },
    ],
    unavailable: [],
  });

  assert.equal(element.selectedEffort(), "low");
  element.selectModel("plain", "codex");
  assert.equal(element.selectedEffort(), "");
});

const DEFERRED = {
  provider: "codex", model: "later", displayName: "Later",
  isDefault: true, effortStatus: "deferred", efforts: [], defaultEffort: null, speeds: [],
};
const LEVELS = { effortStatus: "available", efforts: ["off", "low", "high"], defaultEffort: "low" };

test("only the selected deferred model needs a lookup and both answers gate submission", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server, { models: [...CATALOG.models, DEFERRED], unavailable: [] });
  await answerModes(server);
  assert.equal(server.efforts().length, 0);

  element.selectModel("later", "codex");
  await answerModes(server);
  assert.equal(element.readyForSubmission(), false);
  const [request] = server.efforts();
  assert.deepEqual(Object.fromEntries(request.url.searchParams), { provider: "codex", model: "later" });
  assert.match(menuMarkup(element, "model"), /Checking reasoning levels/);
  server.fireTimers();
  assert.equal(drawing(element).model.busy, true);
  assert.equal(server.efforts().length, 1);

  answer(request, LEVELS);
  await drain();
  assert.equal(element.readyForSubmission(), true);
  assert.equal(element.submissionOptions().effort, "low");
  element.selectEffort("high");
  assert.equal(element.submissionOptions().effort, "high");
});

test("a refused lookup stays blocked until retry confirms there is no adjustment", async (t) => {
  const { element, server } = mount({ taskId: "mine", provider: "codex" });
  t.after(() => server.restore());
  const catalog = { models: [DEFERRED], unavailable: [] };
  await answerModels(server, catalog);
  const [first] = server.efforts();
  assert.equal(first.url.searchParams.get("taskId"), "mine");
  refuse(first, "offline");
  await answerModes(server);
  openModelMenu(element);
  await answerModels(server, catalog);
  assert.equal(server.efforts().length, 1);
  assert.equal(element.readyForSubmission(), false);
  assert.match(menuMarkup(element, "model"), /retry-efforts/);

  element.handleModelIntent({ detail: { type: "retry-efforts" } });
  element.handleModelIntent({ detail: { type: "retry-efforts" } });
  assert.equal(server.efforts().length, 2);
  assert.equal(element.readyForSubmission(), false);
  answer(server.efforts()[1], { effortStatus: "unsupported", efforts: [], defaultEffort: null });
  await drain();
  assert.equal(element.readyForSubmission(), true);
  assert.doesNotMatch(menuMarkup(element, "model"), /retry-efforts|data-effort/);
  assert.equal(element.submissionOptions().effort, undefined);
});

test("a failed lookup keeps speed choices and cannot block a different model", async (t) => {
  const { element, server } = mount({ provider: "codex" });
  t.after(() => server.restore());
  const model = { ...DEFERRED, speeds: [{ id: "fast", name: "Fast" }] };
  await answerModels(server, { models: [model, ...CATALOG.models], unavailable: [] });
  await answerModes(server);
  refuse(server.efforts()[0], "offline");
  await drain();
  assert.match(menuMarkup(element, "model"), /data-speed="fast"/);
  assert.equal(element.readyForSubmission(), false);

  element.selectModel("gpt-6-astra", "codex");
  await answerModes(server);
  assert.equal(element.readyForSubmission(), true);
  assert.doesNotMatch(menuMarkup(element, "model"), /retry-efforts/);
  assert.equal(server.efforts().length, 1);
});

test("an inconclusive or contradictory reply never authorizes a turn", async (t) => {
  const { element, server } = mount({ provider: "codex" });
  t.after(() => server.restore());
  await answerModels(server, { models: [DEFERRED], unavailable: [] });
  await answerModes(server);

  const invalid = [
    DEFERRED,
    { efforts: [], defaultEffort: null },
    { ...LEVELS, efforts: [] },
    { ...LEVELS, efforts: ["high", " "] },
    { ...LEVELS, effortStatus: "unsupported" },
    { ...LEVELS, effortStatus: "unsupported", efforts: [] },
  ];
  for (const [index, result] of invalid.entries()) {
    answer(server.efforts()[index], result);
    await drain();
    assert.equal(element.readyForSubmission(), false);
    assert.deepEqual(element.modelPicker.value.state.selected.reasoning, { type: "failed" });
    element.handleModelIntent({ detail: { type: "retry-efforts" } });
  }

  answer(server.efforts()[invalid.length], LEVELS);
  await drain();
  assert.equal(element.readyForSubmission(), true);
  assert.deepEqual(element.modelPicker.value.state.selected.reasoning, {
    type: "available", levels: LEVELS.efforts, selected: "low",
  });
});

test("changing models, Tasks or disconnecting retires the old reasoning request", async (t) => {
  const { element, server } = mount({ provider: "codex", taskId: "one" });
  t.after(() => server.restore());
  const catalog = { models: [DEFERRED, { ...DEFERRED, model: "other", isDefault: false }], unavailable: [] };
  await answerModels(server, catalog);
  element.selectModel("other", "codex");
  const [first, second] = server.efforts();
  assert.equal(first.signal.aborted, true);
  answer(first, LEVELS);
  await answerModes(server);
  assert.equal(element.readyForSubmission(), false);

  element.reset({ taskId: "two", provider: "codex", initialSelection: { model: "other", effort: "high" } });
  await answerModels(server, catalog);
  assert.equal(second.signal.aborted, true);
  refuse(second, "late");
  await answerModes(server);
  assert.equal(element.readyForSubmission(), false);
  const third = server.efforts()[2];
  assert.equal(third.url.searchParams.get("taskId"), "two");

  element.isConnected = false;
  element.disconnectedCallback();
  assert.equal(third.signal.aborted, true);
  element.isConnected = true;
  element.connectedCallback();
  answer(third, { effortStatus: "unsupported", efforts: [], defaultEffort: null });
  await drain();
  assert.equal(element.readyForSubmission(), false);
  answer(server.efforts()[3], LEVELS);
  await drain();
  assert.equal(element.submissionOptions().effort, "high");
  assert.equal(element.readyForSubmission(), true);
});

test("a fresh inline answer supersedes pending reasoning without waiting for it", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server, { models: [DEFERRED], unavailable: [] });
  const [pending] = server.efforts();
  openModelMenu(element);
  await answerModels(server, { models: [{ ...DEFERRED, ...LEVELS }], unavailable: [] });
  assert.equal(pending.signal.aborted, true);
  assert.equal(element.readyForSubmission(), false);
  refuse(pending, "late");
  await answerModes(server);
  assert.equal(element.readyForSubmission(), true);
  assert.equal(element.submissionOptions().effort, "low");
});

test("keeps a closed picker wordless while its list loads", (t) => {
  const { element, server } = mount({ provider: "codex" });
  t.after(() => server.restore());

  const { model, permission, permissionHidden } = drawing(element);
  assert.equal(model.content, LOADING_SLOT_HTML);
  assert.equal(model.classes.includes("is-deferred"), true);
  assert.equal(model.busy, true);
  assert.equal(model.label, "Choose model");
  assert.equal(model.title, "Loading models");
  assert.equal(permissionHidden, true);
  assert.equal(permission.content, LOADING_SLOT_HTML);
  assert.equal(permission.busy, true);
  // The modes on offer belong to a model, so none are asked for before one.
  assert.deepEqual(server.asked(), []);

  // Showing the ring changes the button's class, not what its slot draws.
  server.fireTimers();
  const ringed = drawing(element).model;
  assert.equal(ringed.classes.includes("is-deferred"), false);
  assert.equal(ringed.content, model.content);
});

test("shows the permission picker once the model is known and its label once a list describes it", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);

  const { permission, permissionHidden } = drawing(element);
  assert.equal(permissionHidden, false);
  assert.equal(permission.content, LOADING_SLOT_HTML);
  assert.equal(permission.classes.includes("is-deferred"), true);
  assert.equal(permission.busy, true);
  assert.equal(permission.title, "Loading permission modes");

  server.fireTimers();
  const ringed = drawing(element).permission;
  assert.equal(ringed.classes.includes("is-deferred"), false);

  await answerModes(server);
  const answered = drawing(element).permission;
  assert.equal(answered.content, permissionButtonHtml("Auto review"));
  assert.equal(answered.busy, false);
  assert.equal(answered.title, "Approve for me");
});

test("a closed permission control keeps what it showed until the delay, then shows the spinner", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  assert.equal(
    drawing(element).permission.content,
    permissionButtonHtml("Auto review"),
  );

  element.selectModel("opus[1m]", "claude");
  const kept = drawing(element).permission;
  assert.equal(kept.content, permissionButtonHtml("Auto review"));
  assert.equal(kept.busy, true);
  assert.equal(kept.classes.includes("is-deferred"), false);

  server.fireTimers();
  const ringed = drawing(element).permission;
  assert.equal(ringed.content, LOADING_SLOT_HTML);
  assert.equal(ringed.classes.includes("is-deferred"), false);

  await answerModes(server);
  const answered = drawing(element).permission;
  assert.equal(answered.content, permissionButtonHtml("Automatic"));
  assert.equal(answered.busy, false);
});

test("counts a pending list once across the requests that ask for it", () => {
  const previousWindow = globalThis.window;
  const timers = [];
  const cleared = [];
  globalThis.window = {
    setTimeout(callback, delay) {
      timers.push({ callback, delay });
      return timers.length;
    },

    clearTimeout(id) {
      cleared.push(id);
    },
  };

  try {
    let renders = 0;
    const owner = {
      draw() {
        renders += 1;
      },
    };
    const feedback = { timer: null, visible: false };

    turnOptions.startLoadingFeedback.call(owner, feedback);
    assert.deepEqual(
      { delay: timers[0].delay, timer: feedback.timer },
      { delay: 180, timer: 1 },
    );
    // A superseding request while the timer is armed keeps that timer.
    turnOptions.startLoadingFeedback.call(owner, feedback);
    assert.deepEqual({ timers: timers.length, timer: feedback.timer }, {
      timers: 1,
      timer: 1,
    });

    timers[0].callback();
    assert.deepEqual(
      { visible: feedback.visible, timer: feedback.timer, renders },
      { visible: true, timer: null, renders: 1 },
    );
    // A superseding request while the ring is showing keeps it showing.
    turnOptions.startLoadingFeedback.call(owner, feedback);
    assert.deepEqual({ timers: timers.length, visible: feedback.visible }, {
      timers: 1,
      visible: true,
    });

    turnOptions.endLoadingFeedback.call(owner, feedback);
    assert.deepEqual(
      { visible: feedback.visible, timer: feedback.timer },
      { visible: false, timer: null },
    );
    turnOptions.startLoadingFeedback.call(owner, feedback);
    assert.deepEqual({ timers: timers.length, timer: feedback.timer }, {
      timers: 2,
      timer: 2,
    });
    turnOptions.endLoadingFeedback.call(owner, feedback);
    assert.equal(cleared.includes(2), true);
  } finally {
    restoreGlobal("window", previousWindow);
  }
});

test("announces a permission list as it goes out and holds a submission until it has settled", async (t) => {
  const { element, events, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  assert.equal(events.at(-1).ready, false);
  await answerModes(server);
  assert.equal(events.at(-1).ready, true);

  element.selectModel("gpt-5.6-sol", "codex");
  assert.deepEqual(events.at(-1), {
    model: "gpt-5.6-sol",
    effort: "low",
    speed: "default",
    permissionMode: "",
    modelExplicit: true,
    speedExplicit: false,
    permissionExplicit: false,
    ready: false,
  });

  refuse(server.permissions().at(-1), "offline");
  await drain();
  assert.equal(events.at(-1).ready, false);
});

test("a Section's later settings move the picker to the model that agent offers and ask for its modes", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  assert.deepEqual(element.submissionOptions(), {
    model: "gpt-6-astra",
    provider: "codex",
    effort: "medium",
    speed: "default",
    permissionMode: "approveForMe",
  });

  element.setContext({
    initialSelection: {
      model: "opus[1m]",
      effort: "max",
      speed: "default",
      permissionMode: "auto",
    },
  });
  assert.equal(server.asked().at(-1), "claude/opus[1m]");
  assert.equal(element.readyForSubmission(), false);
  assert.deepEqual(element.submissionOptions(), {
    model: "opus[1m]",
    provider: "claude",
    effort: "max",
    speed: "default",
  });

  await answerModes(server);
  assert.equal(element.readyForSubmission(), true);
  assert.deepEqual(element.submissionOptions(), {
    model: "opus[1m]",
    provider: "claude",
    effort: "max",
    speed: "default",
    permissionMode: "auto",
  });
});

test("a remembered model name that more than one agent offers is taken as neither", async (t) => {
  const { element, server } = mount({
    initialSelection: { model: "shared", effort: "high" },
  });
  t.after(() => server.restore());
  await answerModels(server, {
    models: [CATALOG.models[0], ...SHARED_NAME_CATALOG.models.map((model) => ({
      ...model,
      isDefault: false,
    }))],
    unavailable: [],
  });

  assert.equal(element.snapshot().model, "gpt-6-astra");
  assert.equal(element.snapshot().effort, "medium");
  assert.deepEqual(server.asked(), ["codex/gpt-6-astra"]);
});

test("a person's picks outlast later settings while the settings they left alone follow", async (t) => {
  const { element, server } = mount({
    initialSelection: {
      model: "gpt-6-astra",
      effort: "max",
      permissionMode: "approveForMe",
    },
  });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  element.selectEffort("high");
  element.handlePermissionSelect({ detail: "askForApproval" });

  element.setContext({
    initialSelection: {
      model: "gpt-5.6-sol",
      effort: "low",
      permissionMode: "fullAccess",
    },
  });
  assert.deepEqual(element.submissionOptions(), {
    model: "gpt-6-astra",
    provider: "codex",
    effort: "high",
    speed: "default",
    permissionMode: "askForApproval",
  });
  assert.deepEqual(server.asked(), ["codex/gpt-6-astra"]);

  element.resetOverrides();
  assert.equal(server.asked().at(-1), "codex/gpt-5.6-sol");
  await answerModes(server);
  assert.deepEqual(element.submissionOptions(), {
    model: "gpt-5.6-sol",
    provider: "codex",
    effort: "low",
    speed: "default",
    permissionMode: "fullAccess",
  });
});

test("reasoning and speed follow only the model they were set on", async (t) => {
  const { element, server } = mount({
    initialSelection: { model: "gpt-5.6-sol", effort: "xhigh", speed: "ultrafast" },
  });
  t.after(() => server.restore());
  await answerModels(server);
  assert.deepEqual(
    [element.selectedEffort(), element.selectedSpeed()],
    ["xhigh", "ultrafast"],
  );

  element.selectModel("gpt-6-astra", "codex");
  assert.deepEqual(
    [element.selectedEffort(), element.selectedSpeed()],
    ["medium", "default"],
  );

  element.selectModel("gpt-5.6-sol", "codex");
  assert.deepEqual(
    [element.selectedEffort(), element.selectedSpeed()],
    ["xhigh", "ultrafast"],
    "the remembered model brings back what was remembered with it",
  );
});

test("a model's speeds follow Normal under the agent's names, and the chosen one marks the closed control", async (t) => {
  const { element, server } = mount({ initialSelection: { model: "gpt-5.6-sol" } });
  t.after(() => server.restore());
  await answerModels(server);

  const speeds = (markup) =>
    [...markup.matchAll(/data-speed="([^"]*)"[^>]*>\s*<span><strong>([^<]*)</g)].map(
      ([, id, name]) => `${id}:${name}`,
    );
  assert.deepEqual(speeds(menuMarkup(element, "model")), [
    "default:Normal",
    "priority:Fast",
    "ultrafast:Ultrafast",
  ]);
  assert.equal(drawing(element).model.classes.includes("has-speed"), false);

  element.selectSpeed("ultrafast");
  const { model } = drawing(element);
  assert.equal(model.classes.includes("has-speed"), true);
  assert.equal(model.title, "GPT-5.6-Sol · low · Ultrafast");
  assert.match(model.content, /<span class="task-model-speed" title="Ultrafast">/);
  assert.deepEqual(element.submissionOptions().speed, "ultrafast");
});

test("a speed the model does not offer is shown and sent as Normal", async (t) => {
  const { element, server } = mount({
    initialSelection: { model: "gpt-6-astra", speed: "ultrafast" },
  });
  t.after(() => server.restore());
  await answerModels(server);
  assert.equal(element.selectedSpeed(), "default");

  element.selectSpeed("ultrafast");
  assert.equal(element.snapshot().speed, "default");
  element.selectSpeed("priority");
  assert.equal(element.snapshot().speed, "priority");
});

test("a Section's remembered agent says whose model a shared name is", async (t) => {
  const { element, server } = mount({
    initialSelection: {
      modelProvider: "claude",
      model: "shared",
      effort: "high",
      speed: "fast",
    },
  });
  t.after(() => server.restore());
  await answerModels(server, {
    models: [CATALOG.models[0], ...SHARED_NAME_CATALOG.models.map((model) => ({
      ...model,
      isDefault: false,
    }))],
    unavailable: [],
  });

  assert.deepEqual(
    [
      element.selectedModel().provider,
      element.selectedModel().model,
      element.selectedEffort(),
      element.selectedSpeed(),
    ],
    ["claude", "shared", "high", "fast"],
  );
});

test("a remembered agent that offers nothing now leaves the default model in place", async (t) => {
  const { element, server } = mount({
    initialSelection: { modelProvider: "grok", model: "grok-4.6", speed: "fast" },
  });
  t.after(() => server.restore());
  await answerModels(server, {
    models: CATALOG.models.filter((model) => model.provider !== "grok"),
    unavailable: [{ provider: "grok", message: "Grok is not installed." }],
  });

  assert.deepEqual(
    [element.selectedModel().provider, element.selectedModel().model, element.selectedSpeed()],
    ["codex", "gpt-6-astra", "default"],
  );
});

test("picking one setting of the model on show keeps the others shown with it", async (t) => {
  const { element, server } = mount({
    initialSelection: { model: "gpt-5.6-sol", effort: "xhigh", speed: "default" },
  });
  t.after(() => server.restore());
  await answerModels(server);

  element.selectSpeed("ultrafast");
  element.setContext({
    initialSelection: { model: "gpt-6-astra", effort: "max", speed: "default" },
  });
  assert.deepEqual(
    [
      element.selectedModel().model,
      element.selectedEffort(),
      element.selectedSpeed(),
    ],
    ["gpt-5.6-sol", "xhigh", "ultrafast"],
  );
});

test("a mode is the person's, then the remembered one, then the list's default, among the modes the list allows", async (t) => {
  const { element, server } = mount({
    provider: "claude",
    initialSelection: { model: "opus[1m]", permissionMode: "auto" },
  });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  assert.equal(element.snapshot().permissionMode, "auto");

  element.selectModel("haiku", "claude");
  await answerModes(server);
  assert.equal(
    element.snapshot().permissionMode,
    "default",
    "this model is not offered the remembered mode, so the list's default stands",
  );

  element.handlePermissionSelect({ detail: "acceptEdits" });
  element.selectModel("opus[1m]", "claude");
  await answerModes(server);
  assert.equal(
    element.snapshot().permissionMode,
    "acceptEdits",
    "a person's pick stands wherever the list allows it",
  );
});

test("Claude's auto mode cannot grant Goose automatic tool approval", async (t) => {
  const { element, server } = mount({
    initialSelection: { modelProvider: "claude", model: "opus[1m]", permissionMode: "auto" },
  });
  t.after(() => server.restore());
  const models = [
    ...CATALOG.models,
    { provider: "goose", model: "test", displayName: "Test", isDefault: true, efforts: [], speeds: [] },
  ];
  await answerModels(server, { models, unavailable: [] });
  await answerModes(server);
  assert.equal(element.snapshot().permissionMode, "auto");

  for (const explicit of [false, true]) {
    if (explicit) element.handlePermissionSelect({ detail: "auto" });
    element.selectModel("test", "goose");
    answer(server.permissions().at(-1), {
      defaultMode: "approve",
      options: [
        { mode: "auto", label: "Allow all", description: "", allowed: true, dangerous: true },
        { mode: "approve", label: "Ask each time", description: "", allowed: true, dangerous: false },
      ],
    });
    await drain();
    assert.equal(element.submissionOptions().permissionMode, "approve");
    assert.equal(element.snapshot().permissionExplicit, false);
    element.selectModel("opus[1m]", "claude");
    await answerModes(server);
    assert.equal(element.snapshot().permissionMode, "auto");
  }
});

test("Caffold decides stays selected across agents that allow it", async (t) => {
  const reviewed = {
    mode: "caffold:decides", label: "Caffold decides", description: "", allowed: true, dangerous: false,
  };
  const { element, server } = mount({
    initialSelection: { modelProvider: "codex", model: "gpt-6-astra", permissionMode: reviewed.mode },
  });
  t.after(() => server.restore());
  await answerModels(server);
  answer(server.permissions().at(-1), { ...CODEX_MODES, options: [...CODEX_MODES.options, reviewed] });
  await drain();
  element.selectModel("opus[1m]", "claude");
  const claude = claudeModes("opus[1m]");
  answer(server.permissions().at(-1), { ...claude, options: [...claude.options, reviewed] });
  await drain();
  assert.equal(element.submissionOptions().permissionMode, reviewed.mode);

  element.handlePermissionSelect({ detail: reviewed.mode });
  element.selectModel("gpt-6-astra", "codex");
  await answerModes(server);
  assert.equal(element.submissionOptions().permissionMode, CODEX_MODES.defaultMode);
});

test("an unreadable permission list reads as unavailable, holds the submission, and is not asked for again", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  refuse(server.permissions().at(-1), "Codex app-server is unavailable.");
  await drain();

  assert.equal(element.readyForSubmission(), false);
  assert.equal(Object.hasOwn(element.submissionOptions(), "permissionMode"), false);
  const { permission } = drawing(element);
  assert.equal(permission.content, permissionButtonHtml("Unavailable"));
  assert.equal(permission.classes.includes("is-unavailable"), true);
  assert.equal(
    permission.title,
    "Permission modes could not be loaded. Codex app-server is unavailable.",
  );

  element.setContext({ locked: true });
  element.setContext({ locked: false });
  assert.deepEqual(server.asked(), ["codex/gpt-6-astra"]);

  element.selectModel("gpt-5.6-sol", "codex");
  assert.deepEqual(server.asked(), ["codex/gpt-6-astra", "codex/gpt-5.6-sol"]);
  await answerModes(server);
  assert.equal(element.readyForSubmission(), true);
  assert.equal(
    drawing(element).permission.classes.includes("is-unavailable"),
    false,
  );
});

test("lists no agent could answer hold the submission and leave no permission control to show", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  for (const request of server.pendingModels()) {
    refuse(request, "The agent could not be reached.");
  }
  await drain();

  assert.equal(element.readyForSubmission(), false);
  const { model, permissionHidden } = drawing(element);
  assert.equal(permissionHidden, true);
  assert.equal(
    model.content,
    '<span class="task-model-name">Unavailable</span>',
  );
  assert.equal(model.classes.includes("is-unavailable"), true);
  assert.equal(
    model.title,
    "Models could not be loaded. No agent offered a model.",
  );
  assert.deepEqual(server.asked(), []);
});

test("a Task whose agent offered no models reads as unavailable for that agent's reason", async (t) => {
  const { element, server } = mount({ provider: "claude" });
  t.after(() => server.restore());
  await answerModels(server, {
    models: CATALOG.models.filter((model) => model.provider !== "claude"),
    unavailable: [{ provider: "claude", message: "Claude is not installed." }],
  });

  assert.equal(element.readyForSubmission(), false);
  const { model, permissionHidden } = drawing(element);
  assert.equal(permissionHidden, true);
  assert.equal(
    model.title,
    "Models could not be loaded. Claude is not installed.",
  );
  assert.deepEqual(server.asked(), []);
});

test("each agent is asked on its own, and the ones that answered are offered while another is on its way", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  assert.deepEqual(server.agentsAsked(), AGENTS);

  for (const agent of ["codex", "claude", "grok", "antigravity", "muse", "goose"]) {
    answer(modelRequest(server, agent), agentShare(CATALOG, agent));
  }
  await drain();
  await answerModes(server);

  assert.equal(element.snapshot().model, "gpt-6-astra");
  assert.equal(element.readyForSubmission(), true);
  const menu = element.modelPicker.value.state;
  assert.deepEqual(
    menu.agents.map(({ provider, state }) => `${provider}:${state}`),
    ["codex:answered", "claude:answered", "grok:answered", "copilot:pending"],
    "Antigravity answered with no models and offers nothing to choose",
  );
  assert.deepEqual(
    [...new Set(menu.offered.map((option) => option.provider))],
    ["codex", "claude", "grok"],
  );
});

test("a Task's composer settles on its own agent's answer without waiting for the others", async (t) => {
  const { element, server } = mount({ provider: "claude" });
  t.after(() => server.restore());

  answer(modelRequest(server, "claude"), agentShare(CATALOG, "claude"));
  await drain();

  assert.equal(element.snapshot().model, "opus[1m]");
  assert.deepEqual(server.asked(), ["claude/opus[1m]"]);
  await answerModes(server);
  assert.equal(element.readyForSubmission(), true);
  assert.equal(server.pendingModels().length, AGENTS.length - 1);
});

test("a remembered model waits for its agent rather than showing another agent's default", async (t) => {
  const { element, server } = mount({
    initialSelection: { modelProvider: "grok", model: "grok-4.6" },
  });
  t.after(() => server.restore());

  answer(modelRequest(server, "codex"), agentShare(CATALOG, "codex"));
  await drain();
  assert.equal(element.snapshot().model, "");
  assert.equal(drawing(element).model.busy, true);
  assert.deepEqual(server.asked(), []);

  answer(modelRequest(server, "grok"), agentShare(CATALOG, "grok"));
  await drain();
  assert.equal(element.snapshot().model, "grok-4.6");
  assert.deepEqual(server.asked(), ["grok/grok-4.6"]);
});

test("without a remembered model the first agent's default waits for that agent and passes on when it fails", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());

  answer(modelRequest(server, "grok"), agentShare(CATALOG, "grok"));
  await drain();
  assert.equal(element.snapshot().model, "", "Codex comes first and is still to answer");

  refuse(modelRequest(server, "codex"), "Codex app-server is unavailable.");
  await drain();
  assert.equal(element.snapshot().model, "", "Claude comes next and is still to answer");

  answer(modelRequest(server, "claude"), agentShare(CATALOG, "claude"));
  await drain();
  assert.equal(element.snapshot().model, "grok-4.6", "Claude offers no default");
});

test("a Goose default that answers first still waits for Muse Code", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  const catalog = {
    models: ["goose", "muse"].map((provider) => ({
      provider, model: provider + "-default", displayName: provider, isDefault: true, efforts: [], speeds: [],
    })),
    unavailable: [],
  };
  for (const agent of AGENTS) {
    if (agent !== "muse") {
      answer(modelRequest(server, agent), agentShare(catalog, agent));
    }
  }
  await drain();
  assert.equal(element.snapshot().model, "");

  answer(modelRequest(server, "muse"), agentShare(catalog, "muse"));
  await drain();
  assert.equal(element.snapshot().model, "muse-default");
});

test("a person can pick an answered model while the model on show still waits", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());

  answer(modelRequest(server, "claude"), agentShare(CATALOG, "claude"));
  await drain();
  assert.equal(element.snapshot().model, "");

  element.selectModel("haiku", "claude");
  assert.equal(element.snapshot().model, "haiku");
  assert.deepEqual(server.asked(), ["claude/haiku"]);
});

test("an agent that could not be asked goes to the menu with its reason", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());

  refuse(modelRequest(server, "copilot"), "Copilot CLI did not answer in time.");
  await answerModels(server);

  assert.deepEqual(element.modelPicker.value.state.agents.at(-1), {
    provider: "copilot",
    state: "failed",
    reason: "Copilot CLI did not answer in time.",
  });
  assert.equal(element.snapshot().model, "gpt-6-astra");
});

test("an agent that is not installed is left out of the menu, and one installed but failing stays with its reason", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());

  await answerModels(server, {
    models: CATALOG.models.filter((model) => model.provider !== "grok"),
    unavailable: [
      { provider: "grok", message: "grok was not found on PATH.", installed: false },
      { provider: "copilot", message: "GitHub Copilot CLI is signed out.", installed: true },
    ],
  });

  const menu = element.modelPicker.value.state;
  assert.deepEqual(
    menu.agents.map(({ provider, state }) => `${provider}:${state}`),
    ["codex:answered", "claude:answered", "copilot:failed"],
  );
  assert.equal(menu.noAgentInstalled, false);
  assert.equal(element.snapshot().model, "gpt-6-astra");
});

test("a Task's own agent stays in its menu when it is not installed", async (t) => {
  const { element, server } = mount({ provider: "grok", allowHandoff: true });
  t.after(() => server.restore());

  await answerModels(server, {
    models: CATALOG.models.filter((model) => model.provider !== "grok"),
    unavailable: [
      { provider: "grok", message: "grok was not found on PATH.", installed: false },
      { provider: "copilot", message: "GitHub Copilot CLI is not installed.", installed: false },
    ],
  });

  const menu = element.modelPicker.value.state;
  assert.deepEqual(
    menu.agents.map(({ provider, state }) => `${provider}:${state}`),
    ["codex:answered", "claude:answered", "grok:failed"],
    "another agent that is not installed is no handoff target",
  );
  assert.equal(menu.noAgentInstalled, false);
  assert.equal(
    drawing(element).model.title,
    "Models could not be loaded. grok was not found on PATH.",
  );
});

test("with no agent installed the menu says so and offers Settings", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());

  await answerModels(server, {
    models: [],
    unavailable: AGENTS.map((provider) => ({
      provider,
      message: `${provider} is not installed.`,
      installed: false,
    })),
  });

  const menu = element.modelPicker.value.state;
  assert.deepEqual(menu.agents, []);
  assert.equal(menu.noAgentInstalled, true);
  assert.equal(
    drawing(element).model.title,
    "Models could not be loaded. No agent is installed.",
  );
  assert.match(menuMarkup(element, "model"), /No agent is installed\./);
  assert.match(
    menuMarkup(element, "model"),
    /data-turn-options-action="settings" data-provider=""/,
  );
});

test("an agent installed after the menu was last opened joins it when the menu opens again", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server, {
    models: CATALOG.models.filter((model) => model.provider !== "grok"),
    unavailable: [
      { provider: "grok", message: "grok was not found on PATH.", installed: false },
    ],
  });
  assert.equal(
    element.modelPicker.value.state.agents.some((agent) => agent.provider === "grok"),
    false,
  );

  openModelMenu(element);
  await answerModels(server);

  assert.equal(
    element.modelPicker.value.state.agents.find((agent) => agent.provider === "grok")
      ?.state,
    "answered",
  );
});

test("Settings opens only on the page of an agent listed as unable to answer", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server, {
    models: CATALOG.models.filter((model) => model.provider !== "grok"),
    unavailable: [
      { provider: "grok", message: "grok is too old.", installed: true },
      { provider: "copilot", message: "GitHub Copilot CLI is not installed.", installed: false },
    ],
  });
  const opened = [];
  element.dispatchEvent = (event) => {
    if (event.type === "caffold:open-settings") opened.push(event);
    return true;
  };

  for (const provider of ["codex", "copilot", "", "grok"]) {
    element.handleModelIntent({ detail: { type: "settings", provider } });
  }

  assert.deepEqual(
    opened.map((event) => event.detail),
    [{ section: "grok" }],
    "an agent that answered, one left out, and the first page while an agent is installed open nothing",
  );
  assert.equal(opened[0].bubbles, true);
  assert.equal(opened[0].composed, true);
});

test("Settings opens on its first page when no agent is installed", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server, {
    models: [],
    unavailable: AGENTS.map((provider) => ({
      provider,
      message: `${provider} is not installed.`,
      installed: false,
    })),
  });
  const opened = [];
  element.dispatchEvent = (event) => {
    if (event.type === "caffold:open-settings") opened.push(event.detail);
    return true;
  };

  element.handleModelIntent({ detail: { type: "settings", provider: "" } });

  assert.deepEqual(opened, [{ section: "" }]);
});

test("asking the other agents again leaves an agent's list that is still on its way to arrive", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  const copilot = modelRequest(server, "copilot");
  for (const agent of ["codex", "claude", "grok", "antigravity", "muse", "goose"]) {
    answer(modelRequest(server, agent), agentShare(CATALOG, agent));
  }
  await drain();

  openModelMenu(element);
  assert.deepEqual(server.agentsAsked(), [
    ...AGENTS,
    "codex",
    "claude",
    "grok",
    "antigravity",
    "muse",
    "goose",
  ]);

  answer(copilot, {
    models: [{
      provider: "copilot",
      model: "auto",
      displayName: "Auto",
      isDefault: true,
      defaultEffort: null,
      efforts: [],
      speeds: [],
    }],
    unavailable: null,
  });
  await drain();

  assert.equal(element.modelPicker.value.state.agents.at(-1).state, "answered");
});

test("opening the model menu asks the agents again and offers what they answer", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);

  openModelMenu(element);
  assert.deepEqual(server.agentsAsked(), [...AGENTS, ...AGENTS]);
  await answerModels(server, {
    models: [...CATALOG.models, NEW_CODEX_MODEL],
    unavailable: [],
  });
  assert.equal(element.snapshot().model, "gpt-6-astra");

  element.selectModel("gpt-7-nova", "codex");
  assert.equal(element.snapshot().model, "gpt-7-nova");
});

test("a list asked for again leaves the control as it was until the answer arrives", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  const shown = drawing(element).model;

  openModelMenu(element);
  server.fireTimers();

  assert.equal(server.pendingModels().length, AGENTS.length);
  assert.deepEqual(drawing(element).model, shown);
  assert.equal(shown.busy, false);
  assert.equal(element.readyForSubmission(), true);
});

test("the menu asks no agent a second time while its list is on its way", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  openModelMenu(element);
  assert.deepEqual(server.agentsAsked(), AGENTS);
  await answerModels(server);
  await answerModes(server);

  openModelMenu(element);
  openModelMenu(element);
  assert.deepEqual(server.agentsAsked(), [...AGENTS, ...AGENTS]);
});

test("a chosen model that leaves the list gives way to the next in line and its modes are asked for", async (t) => {
  const { element, server } = mount({ provider: "codex" });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  assert.equal(element.snapshot().model, "gpt-6-astra");

  openModelMenu(element);
  await answerModels(server, {
    models: [{ ...CATALOG.models[1], isDefault: true }],
    unavailable: [],
  });

  assert.equal(element.snapshot().model, "gpt-5.6-sol");
  assert.deepEqual(server.asked(), ["codex/gpt-6-astra", "codex/gpt-5.6-sol"]);
});

test("a list that cannot be read again reads as unavailable and holds the submission", async (t) => {
  const { element, events, server } = mount({ provider: "codex" });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  assert.equal(element.readyForSubmission(), true);

  openModelMenu(element);
  refuse(modelRequest(server, "codex"), "Codex app-server is unavailable.");
  await drain();

  assert.equal(element.readyForSubmission(), false);
  assert.equal(events.at(-1).ready, false);
  const { model, permissionHidden } = drawing(element);
  assert.equal(permissionHidden, true);
  assert.equal(
    model.content,
    '<span class="task-model-name">Unavailable</span>',
  );
  assert.equal(
    model.title,
    "Models could not be loaded. Codex app-server is unavailable.",
  );
});

test("an agent that cannot be asked at a later opening leaves its Task unavailable for that agent's reason", async (t) => {
  const { element, server } = mount({ provider: "codex" });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);

  openModelMenu(element);
  await answerModels(server, {
    models: CATALOG.models.filter((model) => model.provider !== "codex"),
    unavailable: [{ provider: "codex", message: CODEX_SIGN_IN_REQUIRED }],
  });

  assert.equal(element.readyForSubmission(), false);
  assert.equal(
    drawing(element).model.title,
    `Models could not be loaded. ${CODEX_SIGN_IN_REQUIRED}`,
  );
});

test("a list read again after a failure takes the failure's place", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  for (const request of server.pendingModels()) {
    refuse(request, "The agent could not be reached.");
  }
  await drain();
  assert.equal(drawing(element).model.classes.includes("is-unavailable"), true);

  openModelMenu(element);
  await answerModels(server);
  await answerModes(server);

  assert.equal(drawing(element).model.classes.includes("is-unavailable"), false);
  assert.equal(element.snapshot().model, "gpt-6-astra");
  assert.equal(element.readyForSubmission(), true);
});

test("a list answered after the control is detached is not taken up", async (t) => {
  const { element, server } = mount({ provider: "codex" });
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  openModelMenu(element);
  const late = modelRequest(server, "codex");

  element.disconnectedCallback();
  element.isConnected = false;
  answer(late, {
    models: [{ ...CATALOG.models[1], isDefault: true }],
    unavailable: [],
  });
  await drain();
  element.isConnected = true;
  element.connectedCallback();

  assert.equal(element.snapshot().model, "gpt-6-astra");
  assert.equal(server.models().length, AGENTS.length * 2);

  openModelMenu(element);
  assert.equal(server.models().length, AGENTS.length * 3);
});

test("a list still on its way when the control is detached is asked for again when it returns", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  element.selectModel("grok-4.6", "grok");
  const abandoned = server.permissions().at(-1);

  element.disconnectedCallback();
  element.isConnected = false;
  answer(abandoned, GROK_MODES);
  await drain();
  element.isConnected = true;
  element.connectedCallback();

  assert.deepEqual(server.asked(), [
    "codex/gpt-6-astra",
    "grok/grok-4.6",
    "grok/grok-4.6",
  ]);
  assert.equal(element.readyForSubmission(), false);

  await answerModes(server);
  assert.deepEqual(element.submissionOptions(), {
    model: "grok-4.6",
    provider: "grok",
    effort: "xhigh",
    speed: "default",
    permissionMode: "ask",
  });
});

test("going back to a model whose list is in hand lets the list out for another go", async (t) => {
  const { element, server } = mount();
  t.after(() => server.restore());
  await answerModels(server);
  await answerModes(server);
  element.selectModel("grok-4.6", "grok");
  const abandoned = server.permissions().at(-1);

  element.selectModel("gpt-6-astra", "codex");
  assert.equal(element.readyForSubmission(), true);

  answer(abandoned, GROK_MODES);
  await drain();
  assert.equal(element.snapshot().permissionMode, "approveForMe");
  assert.equal(element.readyForSubmission(), true);
});

test("a submission handed over stays as the person's picks until its overrides are released", async (t) => {
  const { element, server } = mount({ provider: "claude" });
  t.after(() => server.restore());
  await answerModels(server);

  element.reset({
    cwd: "src",
    provider: "claude",
    initialSelection: { model: "opus[1m]", effort: "max", permissionMode: "auto" },
  });
  element.holdSubmissionOptions({
    model: "haiku",
    provider: "claude",
    speed: "default",
    permissionMode: "plan",
  });
  await answerModes(server);
  assert.deepEqual(element.snapshot(), {
    model: "haiku",
    effort: "",
    speed: "default",
    permissionMode: "plan",
    modelExplicit: true,
    speedExplicit: true,
    permissionExplicit: true,
  });

  element.resetOverrides();
  await answerModes(server);
  assert.deepEqual(element.submissionOptions(), {
    model: "opus[1m]",
    provider: "claude",
    effort: "max",
    speed: "default",
    permissionMode: "auto",
  });
});

// Connect the turn options with both picker instances. The agent routes hold each request
// until the test answers it, and the owner records every announced change.
function mount(context = {}) {
  const server = installAgentServer();
  const events = [];
  const element = turnOptionsHost({
    dispatchEvent(event) {
      events.push({ ...event.detail, ready: this.readyForSubmission() });
      return true;
    },
  });
  element.setContext({ cwd: "src", ...context });
  element.isConnected = true;
  element.connectedCallback();
  return { element, events, server };
}

// Keep the last render from each real picker as the parent supplies its snapshots.
function turnOptionsHost(properties = {}) {
  const owner = Object.assign(new TurnOptions(), {
    isConnected: false,
    dataset: {},
    drawn: null,
    renderRoot: {},
    addEventListener() {},
    removeEventListener() {},
    toggleAttribute() {},
    dispatchEvent: () => true,
    performUpdate() {
      this.drawn = this.render();
      this.updated();
    },
    ...properties,
  });

  const ModelPicker = registry.element("caffold-model-picker");
  const model = Object.assign(new ModelPicker(), {
    menu: {
      value: Object.assign(new HTMLElement(), { style: {}, matches: () => false }),
    },
    performUpdate() {
      this.drawn = this.render();
    },
    dispatchEvent: (event) => owner.handleModelIntent(event),
  });
  owner.modelPicker = { value: model };

  const PermissionPicker = registry.element("caffold-permission-picker");
  const permission = Object.assign(new PermissionPicker(), {
    performUpdate() {
      this.drawn = this.render();
    },
    dispatchEvent: (event) => owner.handlePermissionSelect(event),
  });
  owner.permissionPicker = { value: permission };
  return owner;
}

// What the last drawing showed on the two closed controls.
function drawing(element) {
  const button = (picker, name) => {
    const markup = templateHtml(picker.drawn).replace(/\s+/g, " ").replaceAll(" >", ">");
    const [, classes, attributes, content] = new RegExp(
      `<button type="button" class="(${name}[^"]*)"([^>]*)>(.*?)</button>`,
    ).exec(markup);
    const attribute = (key) =>
      new RegExp(` ${key}="([^"]*)"`).exec(attributes)?.[1];
    return {
      classes: classes.split(" "),
      label: attribute("aria-label"),
      title: attribute("title"),
      busy: attribute("aria-busy") === "true",
      disabled: attributes.includes(' ?disabled="true"'),
      content,
    };
  };

  return {
    model: button(element.modelPicker.value, "task-model-button"),
    permission: button(element.permissionPicker.value, "task-permission-button"),
    permissionHidden: /class="task-permission-picker"\s+\?hidden="true"/.test(templateHtml(element.drawn)),
  };
}

// What one menu held in the last drawing.
function menuMarkup(element, kind) {
  return new RegExp(
    `class="task-${kind}-popover-content">([\\s\\S]*?)<caffold-keyboard-navigation-presentation`,
  ).exec(templateHtml(element[`${kind}Picker`].value.drawn).replace(/\s+/g, " "))[1];
}

function installAgentServer() {
  const previous = { fetch: globalThis.fetch, window: globalThis.window };
  const requests = [];
  const timers = [];
  globalThis.window = Object.assign(new EventTarget(), {
    location: { origin: "http://127.0.0.1" },

    setTimeout(callback) {
      timers.push(callback);
      return timers.length;
    },

    clearTimeout(id) {
      if (id) {
        timers[id - 1] = null;
      }
    },
  });
  globalThis.fetch = (url, options) => {
    const response = Promise.withResolvers();
    requests.push({ url: new URL(url), response, signal: options?.signal });
    return response.promise;
  };

  const server = {
    models: () =>
      requests.filter((request) => request.url.pathname === "/api/agent/models"),
    // The model requests still on their way, one per agent asked.
    pendingModels: () => server.models().filter((request) => !request.settled),
    // Which agent each model request asked, in the order they went out.
    agentsAsked: () =>
      server.models().map(({ url }) => url.searchParams.get("provider")),
    efforts: () => requests.filter((request) => request.url.pathname === "/api/agent/efforts"),
    permissions: () =>
      requests.filter(
        (request) => request.url.pathname === "/api/agent/permissions",
      ),
    asked: () =>
      server.permissions().map(({ url }) =>
        `${url.searchParams.get("provider")}/${url.searchParams.get("model")}`
      ),

    fireTimers() {
      timers.forEach((callback, index) => {
        timers[index] = null;
        callback?.();
      });
    },

    restore() {
      restoreGlobal("fetch", previous.fetch);
      restoreGlobal("window", previous.window);
    },
  };
  return server;
}

function openModelMenu(element) {
  const picker = element.modelPicker.value;
  picker.handleBeforeToggle({
    newState: "open",
    target: picker.menu.value,
  });
}

// Every model request still on its way is answered with its agent's share of
// the catalog.
async function answerModels(server, catalog = CATALOG) {
  for (const request of server.pendingModels()) {
    answer(request, agentShare(catalog, request.url.searchParams.get("provider")));
  }
  await drain();
}

// The pending request for one agent's models.
function modelRequest(server, provider) {
  return server
    .pendingModels()
    .find((request) => request.url.searchParams.get("provider") === provider);
}

// The catalog lists every agent; an agent answers with its own models, or with
// why it could not be asked and whether it is installed, which it is unless
// the catalog says otherwise.
function agentShare(catalog, provider) {
  const unavailable = catalog.unavailable.find(
    (agent) => agent.provider === provider,
  );
  return {
    models: catalog.models.filter((model) => model.provider === provider),
    unavailable: unavailable?.message ?? null,
    installed: unavailable?.installed ?? true,
  };
}

async function answerModes(server) {
  const request = server.permissions().at(-1);
  const provider = request.url.searchParams.get("provider");
  answer(
    request,
    provider === "claude"
      ? claudeModes(request.url.searchParams.get("model"))
      : provider === "grok"
        ? GROK_MODES
        : CODEX_MODES,
  );
  await drain();
}

function answer(request, body) {
  request.settled = true;
  request.response.resolve({ ok: true, status: 200, json: async () => body });
}

function refuse(request, message) {
  request.settled = true;
  request.response.resolve({
    ok: false,
    status: 503,
    json: async () => ({ error: { code: "agent_unavailable", message } }),
  });
}

// Every continuation of an answered request is a microtask, so one macrotask
// turn runs them all.
function drain() {
  return new Promise((resolve) => setImmediate(resolve));
}

// The icon set is not loaded here, so the shield renders as its empty label.
function permissionButtonHtml(label) {
  return `<span class="sr-only"></span><span class="task-permission-label">${label}</span>`;
}

const LOADING_SLOT_HTML =
  '<span class="task-picker-spinner" aria-hidden="true"></span>';

function restoreGlobal(name, value) {
  if (value === undefined) {
    delete globalThis[name];
  } else {
    globalThis[name] = value;
  }
}

test("a late prompt response clears only the options captured for that request", () => {
  const element = turnOptionsHost({ reconcile() {} });
  element.holdSubmissionOptions({provider:"antigravity",model:"fixture",effort:"low",permissionMode:"default"});
  const submitted=element.choiceRevision();
  element.holdSubmissionOptions({provider:"antigravity",model:"fixture",effort:"high",permissionMode:"default"});
  const latest=element.choiceRevision();

  assert.equal(element.resetOverrides(submitted),false);
  assert.equal(element.choiceRevision(),latest);
  assert.equal(element.resetOverrides(latest),true);
});

test("every agent gets the viewing Task and old replies cannot cross a Task switch", async (t) => {
  const current = { provider: "codex", taskId: "a", allowHandoff: true };
  const { element, server } = mount(current);
  t.after(() => server.restore());

  const task = ({ url }) => url.searchParams.get("taskId");
  assert.deepEqual(server.agentsAsked(), AGENTS);
  assert.ok(server.models().every((r) => task(r) === "a"));
  answer(modelRequest(server, "codex"), agentShare(CATALOG, "codex"));
  await drain();
  const oldModes = server.permissions().at(-1);
  assert.equal(task(oldModes), "a");

  element.reset({ ...current, taskId: "b" });
  const fromB = server.models().slice(AGENTS.length);
  assert.equal(fromB.length, AGENTS.length);
  assert.ok(fromB.every((r) => task(r) === "b"));
  const oldModels = modelRequest(server, "codex");
  element.reset(current);
  element.setContext(current);
  assert.equal(server.models().length, AGENTS.length * 3);
  assert.equal(element.readyForSubmission(), false);

  const latest = server.models().findLast((r) => r.url.searchParams.get("provider") === "codex");
  assert.equal(task(latest), "a");
  answer(latest, agentShare(CATALOG, "codex"));
  await drain();
  assert.equal(server.permissions().length, 2);
  await answerModes(server);
  refuse(oldModels, "stale models");
  refuse(oldModes, "stale permissions");
  await drain();
  assert.equal(element.submissionOptions().model, "gpt-6-astra");
  assert.equal(element.readyForSubmission(), true);
});

test("a Task's active model change refreshes its choices, a new Task drops its ID", async (t) => {
  const { element, server } = mount({ provider: "goose", taskId: "a", initialSelection: { model: "hidden" } });
  t.after(() => server.restore());
  const model = (name) => ({
    provider: "goose", model: name, displayName: name, isDefault: false, efforts: [], speeds: [],
  });
  await answerModels(server, { models: [model("hidden"), model("shown")], unavailable: [] });
  await answerModes(server);
  assert.equal(element.snapshot().model, "hidden");
  element.setContext({ initialSelection: { model: "shown" } });
  assert.equal(element.readyForSubmission(), false);
  assert.equal(server.pendingModels().length, AGENTS.length);
  await answerModels(server, { models: [model("shown")], unavailable: [] });
  assert.equal(server.permissions().at(-1).url.searchParams.get("taskId"), "a");
  await answerModes(server);
  assert.deepEqual(element.modelPicker.value.state.offered.map((m) => m.model), ["shown"]);

  element.reset();
  assert.ok(server.pendingModels().every((r) => !r.url.searchParams.has("taskId")));
  await answerModels(server);
  assert.equal(server.permissions().at(-1).url.searchParams.has("taskId"), false);
});

test("Goose uses the same remembered, default and first offered model order", async (t) => {
  const { element, server } = mount({ provider: "goose", taskId: "a", initialSelection: { model: "gone" } });
  t.after(() => server.restore());

  const models = ["first", "default", "saved"].map((model) => ({
    provider: "goose", model, displayName: model, isDefault: model === "default", efforts: [], speeds: [],
  }));
  await answerModels(server, { models, unavailable: [] });
  await answerModes(server);
  assert.equal(element.submissionOptions().model, "default");

  element.setContext({ initialSelection: { model: "saved" } });
  await answerModels(server, { models, unavailable: [] });
  await answerModes(server);
  assert.equal(element.submissionOptions().model, "saved");

  element.reset();
  await answerModels(server, { models: [models[0], models[2]], unavailable: [] });
  await answerModes(server);
  assert.equal(element.readyForSubmission(), true);
  assert.equal(element.submissionOptions().model, "first");
  assert.equal(element.snapshot().modelExplicit, false);
});
