import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./command-dialog.js");
const CommandDialog = registry.element("caffold-command-dialog");
const { ScrollSurfaces } = await import("#app/scroll-scope.js");
const { eventIdentityKey } = await import("#app/pages/(task-workspace)/task-events.js");
const { formatDate } = await import("#app/pages/(task-workspace)/task-format.js");
after(() => registry.restore());

test("draws a failed command's details and output, and only the details it has", () => {
  const commandDialog = dialogHost({
    command: {
      key: "item:thread-1::npm",
      command: "npm test",
      cwd: "",
      status: "failed",
      output: "",
      exitCode: 1,
      durationMs: null,
      createdMs: null,
      approvals: [],
    },
  });

  const drawn = html(commandDialog);
  assert.match(
    drawn,
    /<caffold-content-dialog @close="" \.heading="Command output" \.subheading="Failed" \.closeLabel="Close command output" \.keyboardId="task-command:thread-1" data-command-status="failed">/,
  );
  assert.match(drawn, /<dt>Command<\/dt><dd dir="ltr"><code>npm test<\/code><\/dd>/);
  assert.match(drawn, /<dt>Exit code<\/dt><dd><code>1<\/code><\/dd>/);
  assert.doesNotMatch(drawn, /Working directory|Duration|Timeline time/);
  assert.match(drawn, /<pre>\(No output\)<\/pre>/);

  assert.doesNotMatch(drawn, /caffold-code-block/, "a note has no code block");

  const printed = html(dialogHost({
    command: {
      key: "item:thread-1::npm",
      command: "npm test",
      cwd: "",
      status: "failed",
      output: "FAIL src/app.test.js",
      exitCode: 1,
      durationMs: null,
      createdMs: null,
      approvals: [],
    },
  }));
  assert.match(
    printed,
    /<caffold-code-block \.label="Plain text" \.text="FAIL src\/app\.test\.js" \.complete="true"><\/caffold-code-block>/,
  );
  assert.doesNotMatch(printed, /\(No output\)/);

  // Output still being printed is not complete.
  const printing = html(dialogHost({
    command: {
      key: "item:thread-1::npm",
      command: "npm test",
      cwd: "",
      status: "inProgress",
      output: "RUNS src/app.test.js",
      exitCode: null,
      durationMs: null,
      createdMs: null,
      approvals: [],
    },
  }));
  assert.match(
    printing,
    /<caffold-code-block \.label="Plain text" \.text="RUNS src\/app\.test\.js" \.complete="false"><\/caffold-code-block>/,
  );

  const empty = html(dialogHost({}));
  assert.doesNotMatch(empty, /data-command-status="\w/);
  assert.match(empty, /<div class="task-command-dialog-body" data-command-dialog-body><\/div>/);
});

test("says a command is in progress until it ends, and that a declined one was declined", () => {
  const command = commandEvent("cargo", { status: "inProgress" });
  const running = html(dialogHost({ command: view(command) }));
  assert.match(running, /data-command-status="inProgress"/);
  assert.match(running, /\.subheading="In progress"/);
  assert.match(running, /<dt>Status<\/dt><dd>In progress<\/dd>/);
  assert.match(running, /<pre>\(No output yet\)<\/pre>/);

  // The agent asked to run it and the person said no.
  const open = dialogHost({
    command: view(command),
    content: { value: { open: true } },
    requestUpdate() {},
  });
  open.follow([commandEvent("cargo", { status: "declined" })]);
  const declined = html(dialogHost({ command: open.command }));
  assert.match(declined, /data-command-status="declined"/);
  assert.match(declined, /\.subheading="Declined"/);
  assert.match(declined, /<pre>\(No output\)<\/pre>/);
});

test("follows the open command into what is already drawn", () => {
  const running = commandEvent("cargo", { status: "inProgress" });
  const ended = commandEvent("cargo", {
    status: "completed",
    exitCode: 0,
    durationMs: 1_600,
    output: "test result: ok",
  });
  const other = commandEvent("other", {
    status: "failed",
    exitCode: 1,
    output: "other output",
  });
  const dialog = { open: true };
  let updates = 0;
  const host = dialogHost({
    command: view(running),
    openings: 3,
    content: { value: dialog },
    requestUpdate() {
      updates += 1;
    },
  });

  host.follow([other]);
  assert.equal(host.command.status, "inProgress", "another command is not this one");
  assert.equal(updates, 0);

  host.follow([running, other, ended]);
  assert.deepEqual(host.command, {
    ...view(running),
    status: "completed",
    output: "test result: ok",
    exitCode: 0,
    durationMs: 1_600,
  });
  assert.equal(updates, 1);
  assert.equal(host.openings, 3, "following draws into the open output block");
  const drawn = html(dialogHost({ command: host.command, openings: 3 }));
  assert.match(drawn, /\.subheading="Completed"/);
  assert.match(drawn, /\.text="test result: ok"/);

  dialog.open = false;
  host.follow([{ ...ended, payload: { ...ended.payload, output: "later" } }]);
  assert.equal(host.command.output, "test result: ok", "a closed dialog follows nothing");
  assert.equal(updates, 1);
});

test("the open output shows each model approval with its own time", () => {
  const command = commandEvent("cargo", { status: "failed", turnId: "turn" });
  const host = dialogHost({
    command: view(command),
    content: { value: { open: true } },
    requestUpdate() {},
  });
  const decision = (provider, concern, observedMs) => ({
    type: "approval_resolved",
    taskId: command.taskId,
    observedMs,
    payload: {
      turnId: "turn",
      approvalId: provider,
      targetItemId: "cargo",
      outcome: "allow",
      reviewed: { provider, concern, allows: true },
    },
  });

  const first = decision("OpenAI", 0, 1_767_449_900_000);
  const second = decision("Jev", 0.03, 1_767_450_000_000);
  host.follow([command, first, second]);

  const drawn = html(host);
  assert.ok(drawn.includes(`<bdi>OpenAI</bdi> · 0% sure this needs your confirmation · <time>${formatDate(first.observedMs)}</time>`));
  assert.ok(drawn.includes(`<bdi>Jev</bdi> · 3% sure this needs your confirmation · <time>${formatDate(second.observedMs)}</time>`));

  host.follow([command]);
  assert.doesNotMatch(html(host), /Automatic approval/);
});

test("a truncated final report starts one read and closing releases it", () => {
  const running = commandEvent("cargo", { status: "inProgress" });
  const reads = [];
  const host = dialogHost({
    command: view(running),
    content: { value: { open: true } },
    loadOutput(stored) { reads.push(stored); },
    requestUpdate() {},
  });

  host.follow([running]);
  assert.equal(reads.length, 0);

  const ended = commandEvent("cargo", {
    status: "completed",
    output: "preview",
    outputTruncated: true,
  });
  host.follow([ended]);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].itemId, "cargo");
  assert.match(html(host), /Loading full output/);

  reads[0].result = { text: "complete result" };
  host.follow([ended]);
  assert.equal(reads.length, 1);
  assert.match(html(host), /\.text="complete result"/);
  assert.doesNotMatch(html(host), /preview/);

  host.closed();
  assert.ok(reads[0].request.signal.aborted);
  assert.equal(host.stored, null);
  assert.doesNotMatch(html(host), /complete result/);
});

function commandEvent(itemId, payload) {
  return {
    id: `event_${itemId}`,
    taskId: "thread-1",
    type: "command_execution",
    payload: { itemId, command: "cargo test", cwd: "src", ...payload },
    position: { anchorMs: 1_767_450_000_000, index: 0 },
  };
}

// What opening the command would show, before anything follows it.
function view(event) {
  return {
    key: eventIdentityKey(event),
    command: event.payload.command,
    cwd: event.payload.cwd,
    status: event.payload.status,
    output: "",
    fullOutputId: null,
    exitCode: null,
    durationMs: null,
    createdMs: null,
    approvals: [],
  };
}

function dialogHost(properties) {
  const host = Object.create(CommandDialog.prototype, {
    ...Object.getOwnPropertyDescriptors({
      isConnected: true,
      taskId: "thread-1",
      command: null,
    }),
    ...Object.getOwnPropertyDescriptors(properties),
  });
  host.surfaces = new ScrollSurfaces(host);
  return host;
}

function html(commandDialog) {
  return templateHtml(commandDialog.render())
    .replace(/\s+/g, " ")
    .replaceAll(" >", ">")
    .replaceAll("> <", "><")
    .trim();
}
