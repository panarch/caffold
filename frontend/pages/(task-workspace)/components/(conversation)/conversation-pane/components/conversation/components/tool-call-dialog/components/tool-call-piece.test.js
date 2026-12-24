import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../../../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./tool-call-piece.js");
const prototype = registry.element("caffold-tool-call-piece").prototype;
const { ScrollSurfaces } = await import("#app/scroll-scope.js");
after(() => registry.restore());

test("draws JSON indented and text as it came, each in a code block named after it", () => {
  assert.equal(
    html({ piece: { type: "json", value: { noteId: "n-1" } }, complete: true }),
    '<caffold-code-block .label="JSON" .text="{ "noteId": "n-1" }" .complete="true"></caffold-code-block>',
  );
  assert.equal(
    html({ piece: { type: "text", text: "# Note" }, complete: true }),
    '<caffold-code-block .label="Plain text" .text="# Note" .complete="true"></caffold-code-block>',
  );
  assert.equal(
    html({ piece: { type: "text", text: '{"name":' }, complete: false }),
    '<caffold-code-block .label="Plain text" .text="{"name":" .complete="false"></caffold-code-block>',
  );
});

test("draws a note for content it does not show, and for none", () => {
  assert.equal(
    html({ piece: { type: "binary", mediaType: "image/png" } }),
    "<pre>(image/png not shown)</pre>",
  );
  assert.equal(
    html({ piece: { type: "binary", mediaType: null } }),
    "<pre>(Binary content not shown)</pre>",
  );
  assert.equal(
    html({ piece: { type: "none", note: "(No input)" } }),
    "<pre>(No input)</pre>",
  );
});

test("draws an image file as a picture to preview, read from the file", () => {
  const drawn = pieceHost({ piece: { type: "image", path: "/tmp/cwd/red.png" } }).render();

  assert.match(templateHtml(drawn), /<caffold-message-attachments\s/);
  assert.deepEqual(drawn.values.at(-1), [
    { src: "/api/task-image?path=%2Ftmp%2Fcwd%2Fred.png", name: "red.png" },
  ]);
});

test("passes on the keyboard scopes of what it draws, watching itself for what comes later", () => {
  const pull = { scopeId: "tool-call:a:input", clipRoots: [{}] };
  const pulls = [];
  const block = {
    actionHintScope(pulled) {
      pulls.push(pulled);
      return { targets: [{ id: "copy" }], mutationRoots: ["block"] };
    },
    scrollSurfaceScope(pulled) {
      pulls.push(pulled);
      return { surfaces: [{ id: "code" }], mutationRoots: ["block"] };
    },
  };
  const image = { actionHintScope: () => ({ targets: [{ id: "preview:1" }] }) };
  const drawn = pieceHost({ block: { value: block } });

  assert.deepEqual(
    drawn.actionHintScope(pull).targets.map(({ id }) => id),
    ["copy"],
  );
  assert.deepEqual(
    drawn.scrollSurfaceScope(pull).surfaces.map(({ id }) => id),
    ["code"],
  );
  assert.deepEqual(pulls, [pull, pull]);
  assert.deepEqual(
    pieceHost({ image: { value: image } }).actionHintScope(pull).targets,
    [{ id: "preview:1" }],
  );

  const note = pieceHost({});
  for (const scope of [note.actionHintScope(pull), note.scrollSurfaceScope(pull)]) {
    assert.ok(scope.mutationRoots.includes(note.renderRoot));
  }
});

function pieceHost(properties) {
  const root = {};
  const host = elementStandIn(prototype, {
    renderRoot: root,
    shadowRoot: root,
    block: { value: undefined },
    image: { value: undefined },
    ...properties,
  });
  host.surfaces = new ScrollSurfaces(host);
  return host;
}

// Whitespace inside tags goes; what a pre holds stays.
function html(properties) {
  return templateHtml(pieceHost(properties).render())
    .replace(/<[^>]*>/g, (tag) => tag.replace(/\s+/g, " ").replace(" >", ">"))
    .replaceAll("&quot;", '"');
}
