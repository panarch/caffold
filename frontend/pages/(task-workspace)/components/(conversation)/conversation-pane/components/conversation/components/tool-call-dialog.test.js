import assert from "node:assert/strict";
import test, { after } from "node:test";

import { installCustomElementUnitRegistry } from "../../../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./tool-call-dialog.js");
const ToolCallDialog = registry.element("caffold-tool-call-dialog");
const { ScrollSurfaces } = await import("#app/scroll-scope.js");
const { DrawnRefs } = await import("#components/drawn-refs.js");
after(() => registry.restore());

const toolCall = (payload) => ({
  id: "event_tool",
  taskId: "thread-1",
  type: "tool_call",
  payload: { itemId: "tool_item", name: "read_note", ...payload },
});

test("draws a finished call's details, its input, and each piece of its result", () => {
  const input = { noteId: "n-1" };
  const result = [
    { type: "text", text: "# Note" },
    { type: "json", value: { name: "Note" } },
    { type: "binary", mediaType: "image/png" },
  ];
  const dialog = dialogHost({
    toolCall: toolCall({
      server: "caffold",
      status: "completed",
      durationMs: 40,
      input,
      result,
    }),
  });
  const drawn = html(dialog);

  assert.match(drawn, /\.heading="Tool call details" \.subheading="Completed"/);
  assert.match(
    drawn,
    /<dt>Tool<\/dt><dd><code>read_note<\/code><\/dd><\/div><div><dt>Server<\/dt><dd><code>caffold<\/code><\/dd><\/div><div><dt>Status<\/dt><dd>Completed<\/dd><\/div><div><dt>Duration<\/dt><dd>1s<\/dd>/,
  );
  assert.deepEqual(boxes(dialog), [
    { piece: { type: "json", value: input }, complete: true },
    ...result.map((piece) => ({ piece, complete: true })),
  ]);
});

test("says what a call does not have yet, or did not have", () => {
  const running = dialogHost({
    toolCall: toolCall({ status: "inProgress", server: null }),
  });
  const finished = dialogHost({
    toolCall: toolCall({ status: "completed", result: [] }),
  });

  assert.match(html(running), /\.subheading="In progress"/);
  assert.doesNotMatch(html(running), /<dt>Server<\/dt>|<dt>Duration<\/dt>/);
  assert.deepEqual(boxes(running), [
    { piece: { type: "none", note: "(No input)" }, complete: false },
    { piece: { type: "none", note: "(No result yet)" }, complete: false },
  ]);
  assert.deepEqual(boxes(finished), [
    { piece: { type: "none", note: "(No input)" }, complete: true },
    { piece: { type: "none", note: "(No result)" }, complete: true },
  ]);
});

test("draws nothing before a call is opened", () => {
  assert.equal(html(dialogHost({})), "");
});

test("shows the image a call looked at in place of a result that is empty or only a picture", () => {
  const picture = { type: "binary", mediaType: "image/png" };

  for (const result of [[], [picture]]) {
    const viewing = dialogHost({
      toolCall: toolCall({ status: "completed", result, imagePath: "/tmp/cwd/red.png" }),
    });
    assert.deepEqual(headings(viewing), ["Input", "Current image"]);
    assert.deepEqual(boxes(viewing).at(-1).piece, { type: "image", path: "/tmp/cwd/red.png" });

    const other = dialogHost({
      toolCall: toolCall({ status: "completed", result, imagePath: null }),
    });
    assert.deepEqual(headings(other), ["Input", "Result"]);
  }
});

test("keeps a result that says more than the image below it", () => {
  const picture = { type: "binary", mediaType: "image/png" };

  for (const result of [
    [{ type: "text", text: "2 faces found" }],
    [{ type: "binary", mediaType: "application/pdf" }],
    [{ type: "binary", mediaType: null }],
    [picture, { type: "text", text: "2 faces found" }],
    [picture, picture],
  ]) {
    const dialog = dialogHost({
      toolCall: toolCall({ status: "completed", result, imagePath: "/tmp/cwd/red.png" }),
    });
    assert.deepEqual(
      headings(dialog),
      ["Input", "Result", "Current image"],
      JSON.stringify(result),
    );
  }
});

test("follows the open call to its newest report, and only that call", () => {
  const running = toolCall({ status: "inProgress" });
  const finished = toolCall({
    status: "completed",
    result: [{ type: "text", text: "done" }],
  });
  const other = { ...finished, id: "event_other", payload: { ...finished.payload, itemId: "other" } };
  const host = dialogHost({ toolCall: running, content: { value: { open: true } } });

  host.follow([other]);
  assert.equal(host.toolCall, running, "another call does not replace the open one");

  host.follow([finished]);
  assert.equal(host.toolCall, finished);

  host.follow([]);
  assert.equal(host.toolCall, finished, "a call no longer listed keeps what was shown");

  const closed = dialogHost({ toolCall: running, content: { value: { open: false } } });
  closed.follow([finished]);
  assert.equal(closed.toolCall, running, "a closed dialog follows nothing");
});

test("offers the keyboard scopes of the boxes the open call shows, clipped to its body", () => {
  const body = {};
  const covered = {};
  const pulls = { actionHints: [], scroll: [] };
  const box = {
    actionHintScope: (pull) => void pulls.actionHints.push(pull),
    scrollSurfaceScope: (pull) => void pulls.scroll.push(pull),
  };
  // The second piece of the result came after the last draw, so it has no box
  // yet.
  const drawn = new Map([
    ["input", box],
    ["result:0", box],
    ["image", box],
  ]);
  const content = {
    keyboardNavigationContexts(shown) {
      shown.actionHints({ scopeId: "call" });
      shown.scroll({ scopeId: "call", clipRoots: [covered] });
      return ["context"];
    },
  };
  const host = dialogHost({
    toolCall: toolCall({
      status: "completed",
      result: [
        { type: "text", text: "# Note" },
        { type: "json", value: { name: "Note" } },
      ],
      imagePath: "/tmp/cwd/red.png",
    }),
    content: { value: content },
    body: { value: body },
    pieces: { get: (key) => drawn.get(key) },
  });

  assert.deepEqual(host.keyboardNavigationContexts(), ["context"]);
  assert.deepEqual(pulls.actionHints, [
    { scopeId: "call:input" },
    { scopeId: "call:result:0" },
    { scopeId: "call:image" },
  ]);
  assert.deepEqual(
    pulls.scroll.map(({ scopeId, label }) => [scopeId, label]),
    [
      ["call:input", "Tool call input"],
      ["call:result:0", "Tool call result 1"],
      ["call:image", "Current image"],
    ],
  );
  for (const { clipRoots } of pulls.scroll) {
    assert.deepEqual(clipRoots, [body, covered]);
  }

  assert.deepEqual(dialogHost({}).keyboardNavigationContexts(), []);
});

function dialogHost(properties) {
  const host = Object.create(ToolCallDialog.prototype, {
    ...Object.getOwnPropertyDescriptors({
      isConnected: true,
      taskId: "thread-1",
      toolCall: null,
      openings: 1,
      content: { value: undefined },
      body: { value: undefined },
    }),
    ...Object.getOwnPropertyDescriptors(properties),
  });
  host.surfaces = new ScrollSurfaces(host);
  host.pieces ??= new DrawnRefs(host);
  return host;
}

function headings(dialog) {
  return [...html(dialog).matchAll(/<h3 [^>]*>([^<]*)<\/h3>/g)].map(([, title]) => title);
}

// What the dialog gives each box it draws, in order.
function boxes(dialog) {
  const found = [];
  const visit = (value) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (value?._$litType$ || value?._$litDirective$) {
      const at = value.strings?.findIndex((text) => text.endsWith(".piece=")) ?? -1;
      if (at >= 0) {
        found.push({ piece: value.values[at], complete: value.values[at + 1] });
      }
      value.values.forEach(visit);
    }
  };
  visit(dialog.render());
  return found;
}

// Whitespace inside tags and between them goes.
function html(dialog) {
  return templateHtml(dialog.render())
    .replace(/<[^>]*>/g, (tag) => tag.replace(/\s+/g, " ").replace(" >", ">"))
    .replace(/>\s+</g, "><")
    .replaceAll("&quot;", '"')
    .trim();
}
