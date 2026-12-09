import assert from "node:assert/strict";
import test, { after } from "node:test";

import { installCustomElementUnitRegistry } from "../../../../../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./code-block.js");
const { ActionHints } = await import("#app/action-hints.js");
const { ScrollSurfaces } = await import("#app/scroll-scope.js");
const codeBlock = registry.element("caffold-task-code-block").prototype;
after(() => registry.restore());

test("offers Preview only for a Markdown or Mermaid fence and never as a toggle", () => {
  for (const [label, previewLabel] of [
    ["markdown", "Preview Markdown"],
    ["Markdown", "Preview Markdown"],
    ["md", "Preview Markdown"],
    ["mermaid", "Preview Mermaid"],
    ["Mermaid", "Preview Mermaid"],
    ["mdx", null],
    ["mmd", null],
    ["rust", null],
    ["Plain text", null],
  ]) {
    const owner = drawnBlock({ text: "", label });
    const html = templateHtml(owner.render());
    const preview = html.match(/<button[^>]*data-code-action="preview"[^>]*>/)?.[0];
    assert.equal(Boolean(preview), Boolean(previewLabel), label);
    if (previewLabel) {
      assert.match(preview, new RegExp(`aria-label="${previewLabel}"`));
      assert.doesNotMatch(preview, /aria-pressed/);
    }
  }
});

test("draws the text it is given as code under its name", () => {
  const owner = drawnBlock({
    text: '{\n  "name": "<Release notes>"\n}',
    label: "JSON",
    complete: true,
  });

  const html = templateHtml(owner.render());
  assert.match(html, /<span[^>]*class="code-block-label"[^>]*>JSON<\/span>/);
  assert.match(
    html,
    /<pre[^>]*><code>\{\n {2}&quot;name&quot;: &quot;&lt;Release notes&gt;&quot;\n\}<\/code><\/pre>/,
  );
  assert.doesNotMatch(html, /data-code-action="format"/);
});

test("shows complete JSON formatted, pressed, and as written once turned off", () => {
  const owner = drawnBlock({
    text: '{"noteId":"n-1","contentVersion":1}',
    label: "Plain text",
    complete: true,
  });
  const formatted = '{\n  "noteId": "n-1",\n  "contentVersion": 1\n}';

  let html = templateHtml(owner.render());
  assert.equal(owner.shownText, formatted);
  assert.match(html, /<pre[^>]*><code>\{\n {2}&quot;noteId&quot;: &quot;n-1&quot;,\n/);
  const actions = [...html.matchAll(/data-code-action="(\w+)"/g)].map(([, action]) => action);
  assert.deepEqual(actions, ["format", "wrap", "copy"]);
  let format = html.match(/<button[^>]*data-code-action="format"[^>]*>/)[0];
  assert.match(format, /aria-label="Stop formatting JSON"/);
  assert.match(format, /title="Stop formatting JSON"/);
  assert.match(format, /aria-pressed="true"/);

  owner.formatsJson = false;
  html = templateHtml(owner.render());
  assert.equal(owner.shownText, '{"noteId":"n-1","contentVersion":1}');
  assert.match(html, /<code>\{&quot;noteId&quot;:&quot;n-1&quot;,&quot;contentVersion&quot;:1\}<\/code>/);
  format = html.match(/<button[^>]*data-code-action="format"[^>]*>/)[0];
  assert.match(format, /aria-label="Format JSON"/);
  assert.match(format, /aria-pressed="false"/);
});

test("formats nothing until the text is complete, and nothing already formatted", () => {
  const compact = '{"directoryId":"d-1"}';
  const arriving = drawnBlock({ text: compact, label: "Plain text", complete: false });
  const html = templateHtml(arriving.render());
  assert.equal(arriving.shownText, compact);
  assert.doesNotMatch(html, /data-code-action="format"/);

  arriving.complete = true;
  arriving.willUpdate(new Map([["complete", false]]));
  assert.equal(arriving.shownText, '{\n  "directoryId": "d-1"\n}');

  arriving.text = "[INFO] done";
  arriving.willUpdate(new Map([["text", compact]]));
  assert.equal(arriving.shownText, "[INFO] done");
  assert.doesNotMatch(templateHtml(arriving.render()), /data-code-action="format"/);
});

test("turns formatting off and on inside the conversation's keeping of its place", () => {
  const steps = [];
  const owner = drawnBlock({
    text: "[1,2]",
    label: "json",
    complete: true,
  });
  owner.preserveLayout = (mutation) => {
    steps.push("keep place");
    mutation();
    steps.push("kept");
  };
  owner.performUpdate = () => {
    steps.push(`draw ${owner.shownText}`);
  };

  owner.toggleJsonFormat();
  assert.equal(owner.formatsJson, false);
  owner.toggleJsonFormat();
  assert.equal(owner.formatsJson, true);
  assert.deepEqual(steps, [
    "keep place",
    "draw [1,2]",
    "kept",
    "keep place",
    "draw [\n  1,\n  2\n]",
    "kept",
  ]);
});

test("takes Markdown's code, name, completeness, and place keeping, and draws at once", () => {
  const preserveLayout = () => {};
  let draws = 0;
  const owner = Object.create(codeBlock, Object.getOwnPropertyDescriptors({
    text: "",
    label: "Plain text",
    complete: false,
    preserveLayout: null,
    performUpdate: () => {
      draws += 1;
    },
  }));

  owner.setContent("fn main() {}\n", {
    label: "rust",
    complete: true,
    preserveLayout,
  });
  assert.equal(owner.text, "fn main() {}\n");
  assert.equal(owner.label, "rust");
  assert.equal(owner.complete, true);
  assert.equal(owner.preserveLayout, preserveLayout);
  assert.equal(draws, 1);
});

test("requests a preview of the block text as written from its Preview button", () => {
  const events = [];
  const opener = {};
  const owner = Object.create(codeBlock, Object.getOwnPropertyDescriptors({
    text: "## Notes\n\n- first\n",
    formatsJson: true,
    formattedJson: "formatted text the preview never takes",
    previewButton: { value: opener },
    dispatchEvent: (event) => events.push(event),
  }));

  owner.requestPreview();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "caffold:task-markdown-preview-intent");
  assert.equal(events[0].bubbles, true);
  assert.deepEqual(events[0].detail, {
    markdown: "## Notes\n\n- first\n",
    opener,
  });

  owner.previewButton = { value: undefined };
  owner.requestPreview();
  assert.equal(events.length, 1);
});

test("requests a diagram preview of a Mermaid block from its Preview button", () => {
  const events = [];
  const opener = {};
  const owner = Object.create(codeBlock, Object.getOwnPropertyDescriptors({
    text: "flowchart LR\n  A --> B\n",
    previewButton: { value: opener },
    dispatchEvent: (event) => events.push(event),
  }));

  owner.requestMermaidPreview();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "caffold:task-mermaid-preview-intent");
  assert.equal(events[0].bubbles, true);
  assert.equal(events[0].composed, true);
  assert.deepEqual(events[0].detail, {
    source: "flowchart LR\n  A --> B\n",
    opener,
  });

  owner.previewButton = { value: undefined };
  owner.requestMermaidPreview();
  assert.equal(events.length, 1);
});

// A drawn block as its first update leaves it, built without the browser.
function drawnBlock({ text, label, complete = false }) {
  const owner = Object.create(codeBlock, Object.getOwnPropertyDescriptors({
    text,
    label,
    complete,
    copyState: "idle",
    wrapped: false,
    formatsJson: true,
    formattedJson: null,
  }));
  owner.hints = new ActionHints(owner);
  owner.surfaces = new ScrollSurfaces(owner);
  owner.willUpdate(new Map([["text", undefined]]));
  return owner;
}
