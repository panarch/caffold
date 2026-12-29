import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./composer.js");
const { ActionHints } = await import("#app/action-hints.js");
const { applyDisplayLocale } = await import("#app/localization.js");
const Composer = registry.element("caffold-composer");
after(() => registry.restore());

test("offers Send once the turn options have settled what the turn runs under", () => {
  let ready = false;
  const owner = composerHost({
    turnOptions: () => ({ readyForSubmission: () => ready }),
  });
  owner.context.mode = "follow-up";
  owner.voice.phase = "idle";
  owner.state.prompt = "Keep going";
  const action = () => {
    const { kind, disabled } = owner.primaryActionView();
    return { kind, disabled };
  };

  assert.deepEqual(action(), { kind: "send", disabled: true });
  ready = true;
  assert.deepEqual(action(), { kind: "send", disabled: false });

  // Finishing a recording sends it, so it waits as well; stopping a turn sends
  // nothing and does not.
  ready = false;
  owner.voice.phase = "recording";
  assert.deepEqual(action(), { kind: "send", disabled: true });

  owner.voice.phase = "idle";
  owner.state.prompt = "";
  // A Task at work can be stopped whether or not its turn is known yet.
  owner.context.turnActive = true;
  assert.deepEqual(action(), { kind: "stop", disabled: false });
});

test("draws Send again once the turn options take the new context", () => {
  let ready = true;
  let taken = "";
  const drawnSend = [];
  const turnOptions = {
    readyForSubmission: () => ready,
    // A new working directory asks for its own permission list, which the
    // turn options announce as it goes out.
    setContext(context) {
      if (JSON.stringify(context) === taken) {
        return false;
      }
      taken = JSON.stringify(context);
      ready = false;
      owner.turnOptionsChanged({ target: turnOptions });
      return true;
    },
  };
  const owner = composerHost({
    turnOptions: () => turnOptions,
    performUpdate() {
      drawnSend.push(this.primaryActionView().disabled);
    },
  });
  owner.context.mode = "follow-up";
  owner.voice.phase = "idle";
  owner.state.prompt = "Keep going";

  owner.draw();

  assert.deepEqual(drawnSend, [false, true]);
  assert.deepEqual(JSON.parse(taken), {
    cwd: ".",
    taskId: "",
    provider: "",
    allowHandoff: false,
    initialSelection: { modelProvider: "", model: "", effort: "", speed: "default", permissionMode: "" },
    immediate: true,
    locked: false,
    lockedReason: "",
    placement: "above",
    voiceInput: false,
  });
});

test("stops an upload in place of the disabled Send, and names what it stops", () => {
  const owner = composerHost({
    turnOptions: () => ({ readyForSubmission: () => true }),
    activeSubmissionFor: () => ({ id: "uploading" }),
  });
  Object.assign(owner.context, { mode: "follow-up", uploading: true });
  owner.voice.phase = "idle";
  const action = () => {
    const { kind, label, disabled } = owner.primaryActionView();
    return { kind, label, disabled };
  };

  assert.deepEqual(action(), { kind: "stop", label: "Cancel upload", disabled: false });
  owner.context.turnActive = true;
  assert.deepEqual(action(), { kind: "stop", label: "Stop current turn", disabled: false });
  owner.context.interrupting = true;
  assert.deepEqual(action(), { kind: "send", label: "Send prompt", disabled: true });
  owner.context = { ...owner.context, uploading: false, interrupting: false, turnActive: false };
  assert.deepEqual(action(), { kind: "send", label: "Send prompt", disabled: true });
});

test("turns Send while a new Task is being started, and only then", () => {
  const owner = composerHost({
    turnOptions: () => ({ readyForSubmission: () => true }),
    activeSubmissionFor: () => ({ id: "held" }),
  });
  owner.voice.phase = "idle";
  const action = () => {
    const { kind, icon, busy, disabled } = owner.primaryActionView();
    return { kind, icon, busy, disabled };
  };

  assert.deepEqual(action(), { kind: "send", icon: "LoaderCircle", busy: true, disabled: true });
  owner.context.mode = "follow-up";
  assert.deepEqual(action(), { kind: "send", icon: "ArrowUp", busy: false, disabled: true });
});

test("waits with the reason its owner gives, keeping the draft editable", () => {
  let submitted = 0;
  const owner = composerHost({
    turnOptions: () => ({
      readyForSubmission: () => true,
      submissionOptions: () => {
        submitted += 1;
        return {};
      },
      hidePopovers() {},
      setContext() {},
    }),
  });
  Object.assign(owner.context, {
    mode: "follow-up",
    unavailableReason: "Unavailable while the Task is archiving.",
  });
  owner.voice.phase = "idle";
  owner.state.prompt = "Keep this draft";
  const send = () => {
    const { kind, title, disabled } = owner.primaryActionView();
    return { kind, title, disabled };
  };
  const submit = () =>
    owner.handleSubmit({ preventDefault() {}, submitter: null });

  assert.deepEqual(send(), {
    kind: "send",
    title: "Unavailable while the Task is archiving.",
    disabled: true,
  });
  assert.equal(owner.acceptsAttachments(), false);
  assert.equal(owner.voiceDisabled(), true);
  assert.equal(owner.turnOptionsContext().locked, true);
  assert.equal(
    owner.turnOptionsContext().lockedReason,
    "Unavailable while the Task is archiving.",
  );
  assert.equal(owner.promptFieldLocked(), false);
  submit();
  assert.equal(submitted, 0);
  assert.equal(owner.state.prompt, "Keep this draft");

  owner.context.unavailableReason = "";
  assert.deepEqual(send(), {
    kind: "send",
    title: "Send prompt",
    disabled: false,
  });
  assert.equal(owner.acceptsAttachments(), true);
  assert.equal(owner.voiceDisabled(), false);
  assert.equal(owner.turnOptionsContext().locked, false);
  assert.equal(owner.turnOptionsContext().lockedReason, "");
  submit();
  assert.equal(submitted, 1);
});

test("gives a refused new Task's request back to the draft once, though its locked field still shows it", () => {
  const submission = {
    id: "create:1",
    prompt: "Inspect the planner changes",
    attachments: [{ id: "planner-layout" }],
    options: {},
    restorePromptFocusOnRejection: false,
  };
  const owner = composerHost({
    promptField: {
      value: { disabled: true, value: submission.prompt, selectionStart: 0, selectionEnd: 0 },
    },
    activeSubmissions: new Map([[submission.id, submission]]),
  });
  owner.state.activeSubmissionId = submission.id;

  assert.equal(owner.resolveSubmission(submission.id, { status: "rejected", error: "Task creation failed" }), true);

  assert.equal(owner.state.prompt, "Inspect the planner changes");
  assert.deepEqual(owner.state.attachments.map(({ id }) => id), ["planner-layout"]);
  assert.equal(owner.context.requestError, "Task creation failed");
});

test("puts a suggested request after what is being written, ready to read and send", () => {
  const focused = [];
  let locked = false;
  const owner = composerHost({
    promptFieldLocked: () => locked,
    focus() {
      focused.push({ ...this.state });
    },
  });
  const append = (prompt) => owner.appendSuggestedPrompt(prompt);

  assert.equal(append("Compare the two vendors."), true);
  assert.equal(owner.state.prompt, "Compare the two vendors.");

  owner.state.prompt = "Also check this \n\n";
  assert.equal(append("Explain the card approval flow."), true);
  assert.equal(
    owner.state.prompt,
    "Also check this\n\nExplain the card approval flow.",
  );
  assert.equal(owner.state.selectionStart, owner.state.prompt.length);
  assert.equal(owner.state.selectionEnd, owner.state.prompt.length);
  assert.deepEqual(
    focused.map(({ selectionStart }) => selectionStart),
    [24, owner.state.prompt.length],
    "focus lands after each request",
  );

  const before = owner.state.prompt;
  assert.equal(append("  "), false);
  locked = true;
  assert.equal(append("Summarize the failed cases."), false);
  assert.equal(owner.state.prompt, before);
  assert.equal(focused.length, 2);
});

test("takes no text in its prompt field while dictating or creating", () => {
  const owner = (phase, { disabled = false, readOnly = false, mode = "follow-up", submitting = false } = {}) => {
    const host = composerHost({
      activeSubmissionFor: () => (submitting ? { id: "submission" } : null),
    });
    Object.assign(host.context, { disabled, readOnly, mode });
    host.voice.phase = phase;
    return host;
  };
  const locked = (host) => host.promptFieldLocked();

  assert.equal(locked(owner("idle")), false);
  assert.equal(locked(owner("idle", { submitting: true })), false);
  assert.equal(locked(owner("idle", { disabled: true })), false);
  assert.equal(locked(owner("idle", { readOnly: true })), true);
  for (const phase of ["requesting", "recording", "transcribing"]) {
    assert.equal(locked(owner(phase)), true, phase);
  }
  assert.equal(locked(owner("idle", { mode: "create", submitting: true })), true);
});

test("puts messages that never reached the agent ahead of what was written since", (t) => {
  const owner = composerHost();
  Object.assign(owner.state, {
    prompt: "written since",
    attachments: [{ id: "new" }],
  });

  owner.restoreAheadOfDraft(
    ["sent first", "", "sent second"],
    Array.from({ length: 10 }, (_, index) => ({ id: `returned-${index}` })),
  );

  assert.equal(owner.state.prompt, "sent first\n\nsent second\n\nwritten since");
  assert.equal(owner.state.selectionStart, owner.state.prompt.length);
  assert.deepEqual(
    owner.state.attachments.map(({ id }) => id),
    Array.from({ length: 10 }, (_, index) => `returned-${index}`),
  );
  assert.equal(owner.state.attachmentError.message, "Attach up to 10 files.");

  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.equal(owner.state.attachmentError.message, "파일을 최대 10개까지 첨부할 수 있습니다.");
});

test("attaches any file, showing only pictures every agent reads as thumbnails", async () => {
  const previousFileReader = globalThis.FileReader;
  globalThis.FileReader = class extends EventTarget {
    readAsDataURL(file) {
      this.result = `data:${file.type};base64,AAAA`;
      this.dispatchEvent(new Event("load"));
    }
  };
  try {
    const owner = composerHost();
    const file = (name, type, size = 10) => ({ name, type, size });

    await owner.addAttachments([
      file("shot.png", "image/png"),
      file("photo.heic", "image/heic"),
      file("server.log", "text/plain", 5 * 1024 * 1024 * 1024),
      file("huge.png", "image/png", 11 * 1024 * 1024),
      file("too-big.zip", "application/zip", 5 * 1024 * 1024 * 1024 + 1),
    ]);

    assert.deepEqual(
      owner.state.attachments.map(({ name, imageInput, dataUrl }) => ({ name, imageInput, dataUrl })),
      [
        { name: "shot.png", imageInput: true, dataUrl: "data:image/png;base64,AAAA" },
        { name: "photo.heic", imageInput: false, dataUrl: "" },
        { name: "server.log", imageInput: false, dataUrl: "" },
        { name: "huge.png", imageInput: false, dataUrl: "" },
      ],
    );
    assert.equal(owner.state.attachmentError.message, "too-big.zip is larger than 5 GB.");

    await owner.addAttachments([file("", "image/png")], { pasted: true });
    assert.equal(owner.state.attachments.at(-1).name, "clipboard-image-5.png");

    await owner.addAttachments(
      Array.from({ length: 6 }, (_, index) => file(`${index}.txt`, "text/plain")),
    );
    assert.equal(owner.state.attachments.length, 10);
    assert.equal(owner.state.attachmentError.message, "Attach up to 10 files.");
  } finally {
    restoreGlobal("FileReader", previousFileReader);
  }
});

test("takes the files of a drop and refuses the folders in it", async () => {
  const added = [];
  const owner = composerHost({
    acceptsAttachments: () => true,
    async addAttachments(files, options) {
      added.push({ names: files.map(({ name }) => name), error: options.error?.message ?? "" });
    },
  });
  const item = (name, directory) => ({
    kind: "file",
    webkitGetAsEntry: () => ({ isDirectory: directory }),
    getAsFile: () => ({ name }),
  });
  let prevented = false;

  await owner.handleDrop({
    preventDefault() {
      prevented = true;
    },
    dataTransfer: {
      types: ["Files"],
      items: [item("server.log", false), item("src", true)],
      files: [],
    },
  });

  assert.equal(prevented, true);
  assert.equal(owner.dropTarget, false);
  assert.deepEqual(added, [{ names: ["server.log"], error: "Folders cannot be attached." }]);
});

test("hands the agent's count to the context pie without drawing the Composer again", () => {
  const snapshots = [];
  const owner = composerHost({
    contextUsage: { setSnapshot: (context) => snapshots.push(context) },
    draw() {
      throw new Error("a new count is the pie's alone");
    },
  });

  owner.setContextUsage({ usedTokens: 32_147, windowTokens: 200_000 });
  owner.setContextUsage(null);

  assert.deepEqual(snapshots, [{ usedTokens: 32_147, windowTokens: 200_000 }, null]);
});

test("shows the context pie only in a Task's follow-up Composer", () => {
  const owner = composerHost({
    turnOptions: () => ({ readyForSubmission: () => true, snapshot: () => null }),
  });
  Object.assign(owner.context, { mode: "follow-up", taskId: "thread-1" });
  const pieHidden = () =>
    /<caffold-context-usage\s+\?hidden="(true|false)"/.exec(
      templateHtml(owner.render()),
    )[1];

  assert.equal(pieHidden(), "false");

  owner.context = { ...owner.context, mode: "create", taskId: "" };
  assert.equal(pieHidden(), "true");
});

// A Composer with its own fields as it starts, and no drawing of its own.
test("forwards its own handoff intent while retaining the draft and honoring existing locks", () => {
  const options = {};
  const intents = [];
  const owner = composerHost({ turnOptions: () => options, dispatchEvent: event => intents.push(event) });
  Object.assign(owner.context, { mode: "follow-up", allowHandoff: true });
  owner.voice.phase = "idle";
  owner.state.prompt = "Keep this draft";
  const opener = {};
  const request = { target: options, detail: { provider: "claude", opener }, stopPropagation() {} };

  owner.handoffRequested(request);
  assert.deepEqual(intents[0].detail, { type: "handoff", provider: "claude", opener });
  assert.equal(owner.state.prompt, "Keep this draft");

  owner.context.settingsLocked = true;
  owner.handoffRequested(request);
  owner.context.settingsLocked = false;
  owner.context.readOnly = true;
  owner.handoffRequested(request);
  owner.context.readOnly = false;
  owner.context.mode = "create";
  owner.handoffRequested(request);
  owner.context.mode = "follow-up";
  owner.handoffRequested({ ...request, target: {} });
  assert.equal(intents.length, 1);
});

function composerHost(properties = {}) {
  const host = Object.create(Composer.prototype, {
    ...Object.getOwnPropertyDescriptors({
      context: {
        mode: "create",
        taskId: "",
        cwd: ".",
        placeholder: "",
        ariaLabel: "Task prompt",
        submitLabel: "Send prompt",
        cancel: false,
        disabled: false,
        unavailableReason: "",
        settingsLocked: false,
        allowHandoff: false,
        requestError: "",
        turnActive: false,
        uploading: false,
        interrupting: false,
        interruptError: "",
        speed: "default",
      },
      voice: {
        phase: "checking",
        error: "",
        ready: false,
        maxRecordingSeconds: 300,
        elapsedSeconds: 0,
      },
      state: {
        prompt: "",
        attachments: [],
        attachmentError: null,
        selectionStart: 0,
        selectionEnd: 0,
        activeSubmissionId: "",
      },
      activeSubmissions: new Map(),
      dropTarget: false,
      isConnected: false,
      promptField: { value: undefined },
      attachmentStrip: { value: undefined },
      levelMeter: { value: undefined },
      commands: [],
      promptFocused: false,
      commandAnnouncement: "",
      commandMenu: { value: undefined },
      commandHint: { value: undefined },
      dispatchEvent: () => true,
      turnOptions: () => null,
      requestUpdate() {},
      performUpdate() {},
    }),
    ...Object.getOwnPropertyDescriptors(properties),
  });
  host.hints = new ActionHints(host);
  return host;
}

function restoreGlobal(name, value) {
  if (value === undefined) {
    delete globalThis[name];
  } else {
    globalThis[name] = value;
  }
}
