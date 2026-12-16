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
  const drawn = html(
    dialogHost({
      toolCall: toolCall({
        server: "caffold",
        status: "completed",
        durationMs: 40,
        input: { noteId: "n-1" },
        result: [
          { type: "text", text: "# Note" },
          { type: "json", value: { name: "Note" } },
          { type: "binary", mediaType: "image/png" },
          { type: "binary", mediaType: null },
        ],
      }),
    }),
  );

  assert.match(drawn, /\.heading="Tool call details" \.subheading="Completed"/);
  assert.match(drawn, /<dt>Tool<\/dt><dd><code>read_note<\/code><\/dd>/);
  assert.match(drawn, /<dt>Server<\/dt><dd><code>caffold<\/code><\/dd>/);
  assert.match(drawn, /<dt>Duration<\/dt><dd>1s<\/dd>/);
  // The input and each piece with text in it are code blocks, named after
  // what they hold and complete once the call has ended; a tag's whitespace,
  // the JSON's included, reads as spaces.
  assert.match(
    drawn,
    /<caffold-code-block \.label="JSON" \.text="\{ "noteId": "n-1" \}" \.complete="true"><\/caffold-code-block>/,
  );
  assert.match(
    drawn,
    /<caffold-code-block data-tool-call-result-part="text" \.label="Plain text" \.text="# Note" \.complete="true">/,
  );
  assert.match(
    drawn,
    /<caffold-code-block data-tool-call-result-part="json" \.label="JSON" \.text="\{ "name": "Note" \}" \.complete="true">/,
  );
  assert.match(
    drawn,
    /<pre data-tool-call-result-part="binary">\(image\/png not shown\)<\/pre>/,
  );
  assert.match(
    drawn,
    /<pre data-tool-call-result-part="binary">\(Binary content not shown\)<\/pre>/,
  );
});

test("says what a call does not have yet, or did not have", () => {
  const running = html(
    dialogHost({ toolCall: toolCall({ status: "inProgress", server: null }) }),
  );
  const finished = html(
    dialogHost({ toolCall: toolCall({ status: "completed", result: [] }) }),
  );

  assert.match(running, /\.subheading="In progress"/);
  assert.doesNotMatch(running, /<dt>Server<\/dt>|<dt>Duration<\/dt>/);
  assert.match(running, /<pre>\(No input\)<\/pre>/);
  assert.doesNotMatch(running, /caffold-code-block/, "a note has no code block");
  assert.match(running, /<pre data-tool-call-result-part="none">\(No result yet\)<\/pre>/);
  assert.match(finished, /<pre data-tool-call-result-part="none">\(No result\)<\/pre>/);
});

test("draws a running call's code blocks as not yet complete", () => {
  const running = html(
    dialogHost({
      toolCall: toolCall({
        status: "inProgress",
        input: { noteId: "n-1" },
        result: [{ type: "text", text: '{"name":' }],
      }),
    }),
  );

  assert.match(
    running,
    /<caffold-code-block \.label="JSON" \.text="\{ "noteId": "n-1" \}" \.complete="false">/,
  );
  assert.match(
    running,
    /<caffold-code-block data-tool-call-result-part="text" \.label="Plain text" \.text="\{"name":" \.complete="false">/,
  );
});

test("shows the image a call looked at after its result, and nothing for other calls", () => {
  const viewing = html(
    dialogHost({
      toolCall: toolCall({
        name: "view_image",
        status: "completed",
        input: { path: "/tmp/cwd/red.png" },
        result: [],
        imagePath: "/tmp/cwd/red.png",
      }),
    }),
  );
  const reading = html(
    dialogHost({ toolCall: toolCall({ status: "completed", imagePath: null }) }),
  );

  assert.match(
    viewing,
    /data-tool-call-dialog-section="result".*<\/section><section class="task-tool-call-dialog-section" data-tool-call-dialog-section="image" aria-labelledby="task-tool-call-image-title"><h3 id="task-tool-call-image-title">Current image<\/h3><caffold-message-attachments \.attachments=""><\/caffold-message-attachments><\/section>/,
  );
  assert.doesNotMatch(reading, /data-tool-call-dialog-section="image"|caffold-message-attachments/);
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

test("offers the code blocks the open call shows, under the names its boxes had", () => {
  const blocks = new Map([
    ["input", { isConnected: true }],
    ["result:0", { isConnected: true }],
    // A block a call opened earlier drew, now gone.
    ["result:2", { isConnected: false }],
  ]);
  const host = dialogHost({
    toolCall: toolCall({
      status: "completed",
      input: { noteId: "n-1" },
      result: [
        { type: "text", text: "# Note" },
        { type: "binary", mediaType: "image/png" },
        { type: "json", value: { name: "Note" } },
      ],
    }),
    codeBlocks: { get: (key) => blocks.get(key) },
  });

  assert.deepEqual(
    host.shownCodeBlocks().map(({ key, label, block }) => [key, label, block]),
    [
      ["input", "Tool call input", blocks.get("input")],
      ["result:0", "Tool call result 1", blocks.get("result:0")],
    ],
  );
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
      image: { value: undefined },
    }),
    ...Object.getOwnPropertyDescriptors(properties),
  });
  host.surfaces = new ScrollSurfaces(host);
  host.codeBlocks ??= new DrawnRefs(host);
  return host;
}

// Whitespace inside tags and between them goes; what a pre holds stays.
function html(dialog) {
  return templateHtml(dialog.render())
    .replace(/<[^>]*>/g, (tag) => tag.replace(/\s+/g, " ").replace(" >", ">"))
    .replace(/>\s+</g, "><")
    .replaceAll("&quot;", '"')
    .trim();
}
