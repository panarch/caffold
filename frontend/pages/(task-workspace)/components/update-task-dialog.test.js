import assert from "node:assert/strict";
import test, { after } from "node:test";
import { applyDisplayLocale } from "#app/localization.js";

import {
  installCustomElementUnitRegistry,
} from "../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
const { updateTaskFrom, updateTaskPrompt } = await import("./update-task-dialog.js");
const Dialog = registry.element("caffold-update-task-dialog");
const dialog = Dialog.prototype;
const { ActionHints } = await import("#app/action-hints.js");
const { KeyboardContexts } = await import("#app/keyboard-navigation.js");
const { ScrollSurfaces } = await import("#app/scroll-scope.js");
after(() => registry.restore());

const COMMAND =
  '"/Applications/Caffold Server.app/Contents/Resources/caffold" update --app "/Applications/Caffold Server.app" --data-dir "/Users/me/Library/Application Support/Caffold/data" --port 5178';

const STATUS = {
  version: "0.18.2",
  latestRelease: { version: "0.18.3", url: "https://example.test" },
  updateAvailable: true,
  updateTask: {
    cwd: "Users/me/Library/Application Support/Caffold/data/caffold-updates",
    command: COMMAND,
  },
};

test("starts an update only for one the server offers and none is running", () => {
  assert.deepEqual(updateTaskFrom(STATUS), {
    to: "0.18.3",
    cwd: "Users/me/Library/Application Support/Caffold/data/caffold-updates",
    command: COMMAND,
  });
  assert.equal(updateTaskFrom({ ...STATUS, updateTask: undefined }), null);
  assert.equal(updateTaskFrom({ ...STATUS, latestRelease: undefined }), null);
  assert.equal(
    updateTaskFrom({ ...STATUS, runningAttempt: { id: "a", outcome: "running" } }),
    null,
  );
  assert.equal(updateTaskFrom(null), null);
});

test("asks the agent to name the Task, run the command, and recover", (t) => {
  const prompt = updateTaskPrompt({ to: "0.18.3", command: COMMAND });
  assert.equal(
    prompt,
    [
      "Update Caffold on this host to 0.18.3.",
      "",
      '1. Name this Task exactly "Update Caffold to 0.18.3".',
      "2. Run this command and wait for it to finish. It can take several minutes, and Caffold restarts while it runs:",
      "",
      "   ```",
      `   ${COMMAND}`,
      "   ```",
      "",
      "3. Report the result in one or two sentences.",
      "",
      'If the command is cut off, the update keeps going on its own: follow attempts/<latest>/attempt.json in this directory until its outcome is no longer "running". If it reports that the restore failed, read that attempt\'s attempt.json and log.txt, find out why Caffold is not running, and bring a working Caffold back. Do not change anything unrelated to this update.',
    ].join("\n"),
  );
  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.equal(updateTaskPrompt({ to: "0.18.3", command: COMMAND }), prompt);
});

function dialogHost({ accept = true, completion = Promise.resolve({}) } = {}) {
  const events = [];
  const closes = [];
  const host = {
    pending: false,
    error: null,
    createRequestId: 0,
    updateTask: { to: "0.18.3", cwd: STATUS.updateTask.cwd, command: COMMAND },
    turnOptions: {
      value: {
        readyForSubmission: () => true,
        submissionOptions: () => ({
          provider: "codex",
          model: "gpt-6",
          effort: "high",
          speed: "default",
          permissionMode: "fullAccess",
        }),
        resetSpeed() {},
      },
    },
    dialog: { value: { close: (value) => closes.push(value) } },
    updateSetup() {},
    dispatchEvent(event) {
      events.push(event);
      if (accept) {
        event.detail.accepted = true;
        event.detail.completion = completion;
      }
    },
  };
  return { host, events, closes };
}

test("hands the Task to whoever creates Tasks and closes once it exists", async () => {
  const { host, events, closes } = dialogHost();

  await dialog.startUpdate.call(host);

  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.type, "caffold:task-create-intent");
  assert.equal(event.bubbles, true);
  assert.equal(event.detail.type, "start");
  assert.equal(event.detail.request.cwd, STATUS.updateTask.cwd);
  assert.equal(event.detail.request.permissionMode, "fullAccess");
  assert.equal(
    event.detail.request.titleSource,
    updateTaskPrompt({ to: "0.18.3", command: COMMAND }),
  );
  assert.equal(event.detail.submission.prompt, event.detail.request.titleSource);
  assert.match(event.detail.submission.submissionId, /^caffold-update:\d+:1$/);
  assert.deepEqual(closes, ["started"]);
  assert.equal(host.pending, false);
});

test("stays open with the reason when the Task could not start", async () => {
  const refused = dialogHost({ accept: false });
  await dialog.startUpdate.call(refused.host);
  assert.equal(refused.host.error.message, "Another Task is still being created.");
  assert.deepEqual(refused.closes, []);

  const failed = dialogHost({ completion: Promise.reject(new Error("offline")) });
  await dialog.startUpdate.call(failed.host);
  assert.equal(failed.host.error.message, "offline");
  assert.equal(failed.host.pending, false);
  assert.deepEqual(failed.closes, []);
});

test("renders the agreed text and two buttons", () => {
  const owner = Object.create(
    Dialog.prototype,
    Object.getOwnPropertyDescriptors({
      updateTask: { to: "0.18.3", cwd: STATUS.updateTask.cwd, command: COMMAND },
      choosing: true,
      ready: true,
      pending: false,
      error: null,
    }),
  );
  owner.hints = new ActionHints(owner);
  owner.surfaces = new ScrollSurfaces(owner);
  owner.keyboard = new KeyboardContexts(owner);
  const drawn = templateHtml(owner.render()).replace(/\s+/g, " ");

  assert.match(drawn, /<h2 id="caffold-update-task-title">Update Caffold to 0\.18\.3<\/h2>/);
  assert.match(
    drawn,
    /An agent runs the update in a new Task\. If 0\.18\.3 does not start, the previous version is restored\./,
  );
  assert.match(
    drawn,
    /Running Tasks keep going while Caffold restarts\. Claude sessions stop if it takes more than 10 minutes\. Open terminals close\./,
  );
  assert.match(
    drawn,
    /To let the agent recover Caffold even if the restore fails, choose the mode that allows everything \(Full access or Allow all\)\. Other modes can stop at the update command, and no one can answer approvals while Caffold restarts, including Caffold decides\./,
  );
  assert.match(drawn, /<caffold-task-turn-options @caffold:task-turn-options-change="" >/);
  assert.match(drawn, /\?disabled="false" @click="" ><span class="sr-only"><\/span>Cancel</);
  assert.match(drawn, /\?disabled="false" ><span class="sr-only"><\/span>Start Update</);
  assert.equal(
    [...drawn.matchAll(/<caffold-keyboard-navigation-presentation/g)].length,
    1,
  );
});
