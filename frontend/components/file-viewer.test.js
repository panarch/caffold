import assert from "node:assert/strict";
import test, { after } from "node:test";

import { PreviewFiles } from "./file-viewer/preview-files.js";
import { fileServer, PREVIEW_ORIGIN } from "../tests/support/preview-file-server.js";
import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./file-viewer.js");
const fileViewer = registry.element("caffold-review-file-viewer").prototype;
after(() => registry.restore());

// A viewer whose own declarations make `ownTarget` and `ownSurface`, and
// whose drawn children are the given refs.
function viewerWith(state, children = {}) {
  const owner = elementStandIn(fileViewer, {
    state,
    hints: {
      scope: () => ({ blocked: false, targets: [{ id: "own" }], mutationRoots: [owner], scrollRoots: [] }),
    },
    surfaces: {
      scope: () => ({ blocked: false, surfaces: [{ id: "own" }], mutationRoots: [owner], resizeElements: [], scrollRoots: [] }),
    },
    codeViewer: { value: children.codeViewer },
    diffViewer: { value: children.diffViewer },
    preview: { value: children.preview },
    documentViewer: { value: children.documentViewer },
    visualDiff: { value: children.visualDiff },
    changeControl: { value: children.changeControl },
    details: { value: children.details },
  });
  return owner;
}

test("merges the Action Hints of the Markdown preview it draws", () => {
  let received;
  const preview = {
    actionHintScope(pull) {
      received = pull;
      return { targets: [{ id: "preview-link" }] };
    },
  };
  const layout = { id: "layout" };
  const actions = { link: "link.open" };
  const owner = viewerWith({ status: "markdown" }, { preview });

  const scope = owner.actionHintScope({
    scopeId: "review:viewer",
    actions,
    clipRoots: [layout],
  });

  assert.deepEqual(scope.targets.map(({ id }) => id), ["own", "preview-link"]);
  assert.deepEqual(received, {
    scopeId: "review:viewer:preview",
    actions,
    clipRoots: [owner, layout],
  });

  assert.deepEqual(
    viewerWith({ status: "file" }).actionHintScope({ scopeId: "review:viewer" })
      .targets.map(({ id }) => id),
    ["own"],
  );
});

test("merges File details' Action Hints under the viewer's own scope, with the actions it was given", () => {
  let received;
  const details = {
    actionHintScope(pull) {
      received = pull;
      return { targets: [{ id: "details:open" }] };
    },
  };
  const layout = { id: "layout" };
  const actions = { details: "navigation.file-details.open" };
  const owner = viewerWith({ status: "file" }, { details });

  const scope = owner.actionHintScope({
    scopeId: "review:viewer",
    actions,
    clipRoots: [layout],
  });

  assert.deepEqual(scope.targets.map(({ id }) => id), ["own", "details:open"]);
  assert.deepEqual(received, {
    scopeId: "review:viewer",
    actions,
    clipRoots: [owner, layout],
  });
});

test("names the source surface after the file it shows", () => {
  let received;
  const codeViewer = {
    scrollSurfaceScope(pull) {
      received = pull;
      return { surfaces: [{ id: "source" }] };
    },
  };
  const owner = viewerWith(
    { status: "file", presentation: { title: "PLAN.md" } },
    { codeViewer },
  );

  assert.deepEqual(
    owner.scrollSurfaceScope({ scopeId: "review:viewer" }).surfaces.map(({ id }) => id),
    ["own", "source"],
  );
  assert.deepEqual(received, {
    scopeId: "review:viewer:source",
    label: "PLAN.md source",
    clipRoots: [owner],
  });
});

test("passes scrolling and Action Hints to the document viewer of its kind", () => {
  for (const { kind, title } of [
    { kind: "pdf", title: "manual.pdf" },
    { kind: "docx", title: "report.docx" },
    { kind: "pptx", title: "deck.pptx" },
    { kind: "xlsx", title: "budget.xlsm" },
  ]) {
    const received = {};
    const documentViewer = {
      scrollSurfaceScope(pull) {
        received.scroll = pull;
        return { surfaces: [{ id: kind }] };
      },

      actionHintScope(pull) {
        received.actions = pull;
        return { targets: [{ id: `${kind}-link` }] };
      },
    };
    const owner = viewerWith(
      { status: "document", document: { kind }, presentation: { title } },
      { documentViewer },
    );
    const actions = { link: "link.open", button: "button.activate" };

    assert.deepEqual(
      owner.scrollSurfaceScope({ scopeId: "review:viewer" }).surfaces.map(({ id }) => id),
      ["own", kind],
    );
    assert.deepEqual(received.scroll, {
      scopeId: `review:viewer:${kind}`,
      label: `${title} preview`,
      clipRoots: [owner],
    });

    assert.deepEqual(
      owner.actionHintScope({ scopeId: "review:viewer", actions }).targets.map(({ id }) => id),
      ["own", `${kind}-link`],
    );
    assert.deepEqual(received.actions, {
      scopeId: "review:viewer:document",
      actions,
      clipRoots: [owner],
    });
  }
});

test("names where the leaf it shows was last read", () => {
  const code = { anchor: { page: 30, fraction: 0.25 }, left: 0 };
  const scroll = { top: 40, left: 0 };
  const anchor = { page: 2, fraction: 0.5 };
  const workbook = { sheet: "Q2", scrolls: new Map() };
  const leaf = (position) => ({ readingPosition: () => position });

  for (const [state, children, expected] of [
    [{ status: "file" }, { codeViewer: leaf(code) }, code],
    [{ status: "diff" }, { diffViewer: leaf(code) }, code],
    [{ status: "markdown" }, { preview: leaf(scroll) }, scroll],
    [{ status: "document", document: { kind: "pdf" } }, { documentViewer: leaf(anchor) }, anchor],
    [{ status: "document", document: { kind: "xlsx" } }, { documentViewer: leaf(workbook) }, workbook],
    [{ status: "visual" }, { visualDiff: leaf(anchor) }, anchor],
    [{ status: "image" }, {}, null],
    [{ status: "loading" }, { codeViewer: leaf(code) }, null],
  ]) {
    assert.equal(viewerWith(state, children).readingPosition(), expected, state.status);
  }
});

test("opens source or a diff where its owner kept it, and ignores another kind of place", () => {
  const owner = viewerWith({ status: "empty" });
  owner.previewFiles = new PreviewFiles(() => {});
  owner.details = { value: null };
  owner.zoomControl = { value: null };
  const file = { path: "a.js", content: "a" };
  const kept = { anchor: { page: 40, fraction: 0.5 }, left: 3 };

  owner.setFile(file, { position: kept });
  assert.deepEqual(owner.state.position, { scroll: kept, line: undefined });

  for (const other of [{ page: 1, fraction: 0.5 }, { top: 40, left: 3 }]) {
    owner.setFile(file, { position: other });
    assert.deepEqual(owner.state.position, { scroll: null, line: undefined });
  }

  owner.setDiff({ path: "a.js", diff: "" }, { position: kept });
  assert.deepEqual(owner.state.position, { scroll: kept, line: undefined });
});

for (const [name, toggle, field] of [
  ["Wrap", fileViewer.toggleWrap, "wrap"],
  ["Minimap", fileViewer.toggleMinimap, "minimap"],
]) {
  test(`keeps ${name} as the device's choice and tells every file viewer on the page`, () => {
    const key = `caffold:file-viewer-${field}`;
    const stored = new Map();
    const sent = [];
    let storageWorks = true;
    globalThis.window = {
      localStorage: {
        setItem(key, value) {
          if (!storageWorks) {
            throw new Error("storage unavailable");
          }
          stored.set(key, value);
        },
      },
      dispatchEvent: (event) => sent.push(event),
    };
    const owner = elementStandIn(fileViewer, { [field]: false });

    toggle.call(owner);
    assert.equal(stored.get(key), "true");
    assert.equal(sent[0].type, `${key}-change`);
    assert.deepEqual(sent[0].detail, { [field]: true });
    assert.equal(owner[field], false, "the viewer follows the event like the rest");

    owner[field] = true;
    storageWorks = false;
    toggle.call(owner);
    assert.equal(stored.get(key), "true");
    assert.deepEqual(sent[1].detail, { [field]: false });
  });
}

// Load requests, the retained-content timer, and arriving states reach the
// viewer separately; these cover every transition of that model.
function retainingViewer(state) {
  const timers = new Map();
  let nextTimerId = 0;
  globalThis.window = {
    setTimeout(callback, delay) {
      nextTimerId += 1;
      timers.set(nextTimerId, { callback, delay });
      return nextTimerId;
    },

    clearTimeout(id) {
      timers.delete(id);
    },
  };

  const owner = {
    state,
    retainedContent: null,
    renders: [],
    closedDetails: 0,
    details: { value: { deactivate: () => (owner.closedDetails += 1) } },
    zoomControl: { value: null },
    previewFiles: new PreviewFiles(() => {}),
    requestUpdate() {},
  };
  // Each state the viewer shows is one it draws.
  owner.show = () => {
    owner.renders.push(owner.state);
    fileViewer.show.call(owner);
  };
  for (const method of [
    "setLoading",
    "finishRetainedContent",
    "cancelRetainedContent",
    "deactivate",
    "closeZoomPopover",
    "setNotice",
    "setError",
    "setReadFailure",
    "setEmpty",
  ]) {
    owner[method] = fileViewer[method].bind(owner);
  }

  const runTimers = () => {
    for (const [id, timer] of [...timers]) {
      timers.delete(id);
      timer.callback();
    }
  };
  return { owner, timers, runTimers };
}

after(() => {
  delete globalThis.window;
});

const shown = { status: "notice", message: "README.md", actionLabel: "", action: null, presentation: { title: "" } };

test("keeps shown content while another file loads and replaces it when that file arrives", () => {
  const { owner, timers } = retainingViewer(shown);

  owner.setLoading({ title: "next.md" });
  assert.equal(owner.state, shown, "the previous content stays");
  assert.deepEqual(owner.renders, []);
  assert.deepEqual([...timers.values()].map((timer) => timer.delay), [180]);

  owner.setNotice("next.md");
  assert.equal(timers.size, 0, "an arriving state ends the wait");
  assert.equal(owner.retainedContent, null);
  assert.equal(owner.state.message, "next.md");
  assert.equal(owner.renders.length, 1);
});

test("a wait past its deadline shows the latest request's loading state at once", () => {
  const { owner, timers, runTimers } = retainingViewer(shown);

  owner.setLoading({ title: "first.md" });
  owner.setLoading({ title: "second.md" });
  assert.equal(timers.size, 1, "a later request keeps the first deadline");
  assert.equal(owner.state, shown);

  runTimers();
  assert.deepEqual(owner.state, {
    status: "loading",
    presentation: { title: "second.md" },
    waited: true,
  });
  assert.equal(owner.retainedContent, null);
  assert.equal(owner.renders.length, 1);

  owner.setLoading({ title: "third.md" });
  assert.deepEqual(owner.state, {
    status: "loading",
    presentation: { title: "third.md" },
    waited: true,
  });
  assert.equal(timers.size, 0, "a request while loading stays in the loading state");
});

test("with nothing shown, a request loads at once and leaves the phrase its own delay", () => {
  const { owner, timers } = retainingViewer({ status: "empty" });

  owner.setLoading({ title: "first.md" });
  assert.deepEqual(owner.state, {
    status: "loading",
    presentation: { title: "first.md" },
    waited: false,
  });
  assert.equal(timers.size, 0);
  assert.equal(owner.renders.length, 1);

  owner.setNotice("first.md");
  assert.equal(owner.state.status, "notice", "an arriving state replaces the loading state");
});

test("a file no viewer shows gets a notice, and only a file that could not be read is an error", () => {
  const presentation = { title: "app.apk", details: { downloadPath: "repo/app.apk" } };
  const answers = [
    ["binary_file", "notice", "This file cannot be previewed."],
    ["invalid_utf8", "notice", "This file cannot be previewed."],
    ["file_too_large", "notice", "Text files larger than 1 MB cannot be previewed."],
    ["not_found", "error", "This file could not be found."],
    ["filesystem_error", "error", "Cannot open this file."],
    [undefined, "error", "Cannot open this file."],
  ];

  for (const [code, status, text] of answers) {
    const { owner } = retainingViewer({ status: "empty" });
    const refused = Object.assign(new Error("repo/app.apk (4038244 bytes)"), { code });

    owner.setReadFailure(presentation, refused);

    assert.equal(owner.state.status, status, code);
    assert.equal(owner.state.message ?? owner.state.error.message, text, code);
    assert.equal(owner.state.presentation, presentation, "File details stays");
  }
});

test("deactivation ends the wait and leaves the previous content shown", () => {
  const { owner, timers } = retainingViewer(shown);

  owner.setLoading({ title: "next.md" });
  assert.equal(owner.closedDetails, 0, "a request alone leaves File details open");
  owner.deactivate();
  assert.equal(owner.closedDetails, 1, "deactivation closes File details");
  assert.equal(timers.size, 0);
  assert.equal(owner.retainedContent, null);
  assert.equal(owner.state, shown);

  owner.setLoading({ title: "next.md" });
  assert.equal(timers.size, 1, "a request after reactivation waits again");
});

test("a deadline whose wait already ended changes nothing", () => {
  const { owner, timers } = retainingViewer(shown);

  owner.setLoading({ title: "next.md" });
  const [stale] = [...timers.values()];
  owner.setEmpty();
  stale.callback();
  assert.deepEqual(owner.state, { status: "empty" });
  assert.equal(owner.renders.length, 1);
});

function previewHost(t, status = "document") {
  globalThis.window = { location: new URL(PREVIEW_ORIGIN) };
  const host = elementStandIn(fileViewer, {
    state: status === "image"
      ? { status, image: { path: "picture.png", name: "picture.png" } }
      : { status, document: { kind: "pdf", path: "document.pdf" } },
    previewFiles: new PreviewFiles((slot) => host.previewChanged(slot)),
    details: { value: null },
    zoomControl: { value: null },
    requestUpdate() {},
  });
  t.after(() => host.deactivate());
  return host;
}

test("hands the document viewer where the next file opens, and none for a file kept nowhere", async (t) => {
  fileServer(t, { "p1.pdf": { text: "first", version: "v1" } });
  const host = previewHost(t);
  const anchor = { page: 3, fraction: 0.2 };

  host.setDocument({ kind: "pdf", path: "p1.pdf" }, { position: anchor });
  assert.equal(host.documentPosition, anchor);
  await host.previewFiles.document.file;

  host.setDocument({ kind: "pdf", path: "p1.pdf" });
  assert.equal(host.documentPosition, null);
});

test("switching the document renderer at the same path hands it a fresh first read", async (t) => {
  const server = fileServer(t, { "manual": { text: "contents", version: "v1" } });
  const host = previewHost(t);
  host.setDocument({ kind: "docx", path: "manual" });
  const first = host.previewFiles.document;
  await first.file;

  host.setDocument({ kind: "pdf", path: "manual" }, { recheck: true });
  const next = host.previewFiles.document;
  assert.notEqual(next, first);
  assert.equal(next.newerCopy, false);
  assert.equal(await (await next.file).text(), "contents");
  assert.deepEqual(server.requests, ["manual", "manual"]);
});

test("a preview keeps the zoom chosen while its file is read again, and another file opens fitted to the width", async (t) => {
  fileServer(t, {
    "z1.pdf": { text: "first", version: "v1" },
    "z2.pdf": { text: "second", version: "v1" },
  });
  const host = previewHost(t);

  host.setDocument({ kind: "pdf", path: "z1.pdf" });
  assert.deepEqual(host.zoom, { fit: "width" });
  await host.previewFiles.document.file;
  host.chooseZoom({ detail: { zoom: { percent: 150 }, dragging: true } });
  host.showZoomShown({ detail: { percent: 150 } });
  assert.deepEqual(host.zoom, { percent: 150 });
  assert.equal(host.zoomDragging, true);

  host.setDocument({ kind: "pdf", path: "z1.pdf" }, { recheck: true });
  assert.deepEqual(host.zoom, { percent: 150 }, "reading the same file again keeps it");
  assert.equal(host.shownPercent, 150);

  host.setDocument({ kind: "pdf", path: "z2.pdf" });
  assert.deepEqual(host.zoom, { fit: "width" });
  assert.equal(host.zoomDragging, false);
  assert.equal(host.shownPercent, null, "nothing is shown until the new file is drawn");
});

test("another picture opens fitted to the width and is measured anew", (t) => {
  fileServer(t, {});
  const host = previewHost(t, "image");
  host.zoom = { percent: 200 };
  host.shownPercent = 200;
  host.imageNaturalWidth = 1170;
  host.imageDrawn = true;

  host.setImage({ path: "picture.png", name: "picture.png", imageType: "PNG" });
  assert.deepEqual(host.zoom, { percent: 200 }, "the same picture keeps its zoom");

  host.setImage({ path: "other.png", name: "other.png", imageType: "PNG" });
  assert.deepEqual(host.zoom, { fit: "width" });
  assert.equal(host.shownPercent, null);
  assert.equal(host.imageNaturalWidth, 0);
  assert.equal(host.imageDrawn, false);
});

test("measures a drawn picture as the percent of its own width it shows", () => {
  const owner = elementStandIn(fileViewer, {
    state: { status: "image" },
    imageDrawn: true,
    imagePreview: {
      value: { naturalWidth: 1170, getBoundingClientRect: () => ({ width: 585 }) },
    },
  });

  fileViewer.measureImage.call(owner);
  assert.equal(owner.shownPercent, 50);

  owner.imageDrawn = false;
  owner.imagePreview.value.getBoundingClientRect = () => ({ width: 1170 });
  fileViewer.measureImage.call(owner);
  assert.equal(owner.shownPercent, 50, "a picture not drawn yet is not measured");
});

test("keeps the middle of a picture where it is when its zoom changes", () => {
  const stage = {
    scrollLeft: 100,
    scrollTop: 400,
    clientWidth: 400,
    clientHeight: 300,
    scrollWidth: 1000,
    scrollHeight: 2000,
  };
  const owner = elementStandIn(fileViewer, {
    state: { status: "image" },
    imageStage: { value: stage },
    imagePreview: { value: null },
    changeControl: { value: null },
    imagePlace: null,
  });

  fileViewer.chooseZoom.call(owner, { detail: { zoom: { percent: 200 }, dragging: false } });
  stage.scrollWidth = 2000;
  stage.scrollHeight = 4000;
  fileViewer.updated.call(owner);

  assert.deepEqual(owner.zoom, { percent: 200 });
  assert.equal(stage.scrollLeft, 0.3 * 2000 - 200);
  assert.equal(stage.scrollTop, 0.275 * 4000 - 150);
  assert.equal(owner.imagePlace, null);
});

test("a failed first image read surfaces the viewer error and reopening can draw it", async (t) => {
  const images = { "missing.png": { text: "png", version: "v1", failing: true } };
  const server = fileServer(t, images);
  const host = previewHost(t, "image");
  const image = { name: "missing.png", path: "missing.png", imageType: "PNG" };

  host.setImage(image);
  await t.waitFor(() => assert.equal(host.state.status, "error"));
  assert.equal(host.state.error.message, "Image preview failed to load.");

  images["missing.png"].failing = false;
  host.setImage(image);
  await t.waitFor(() => assert.match(host.imageSource, /^blob:/));
  assert.deepEqual(server.requests, ["missing.png", "missing.png"]);
});

test("deactivation drops the document binding and aborts its first read", async (t) => {
  const server = fileServer(t, {});
  server.holding = true;
  const host = previewHost(t);
  host.setDocument({ kind: "pdf", path: "pending.pdf" });
  const canceled = assert.rejects(host.previewFiles.document.file, { name: "AbortError" });

  host.deactivate();
  assert.equal(host.previewFiles.document, null);
  server.letThrough();
  await canceled;
});

test("a recheck applies only to a preview held before the new state", async (t) => {
  const server = fileServer(t, { "a10.pdf": { text: "first", version: "v1" } });
  const host = previewHost(t);

  host.setDocument({ kind: "pdf", path: "a10.pdf" }, { recheck: true });
  await host.previewFiles.document.file;
  assert.deepEqual(server.requests, ["a10.pdf"], "a file shown for the first time is fetched once");

  host.setDocument({ kind: "pdf", path: "a10.pdf" }, { recheck: true });
  await t.waitFor(() => assert.equal(server.requests.length, 2));
  host.setDocument({ kind: "pdf", path: "a10.pdf" });
  assert.equal(server.requests.length, 2, "a load without recheck shows the file held");
});

test("Visual fetches each side once and asks again only for the working tree side", async (t) => {
  const kept = "b".repeat(40);
  const gone = "c".repeat(40);
  const server = fileServer(t, {
    [kept]: { text: "before", version: kept, type: "image/png" },
    "repo/v1.png": { text: "after", version: "v1", type: "image/png" },
  });
  const host = previewHost(t, "image");
  const handed = [];
  Object.defineProperty(host, "visualDiffElement", {
    get: () => ({ setComparison: ({ sides }) => handed.push(sides) }),
  });
  const presentation = { title: "v1.png" };
  const versions = {
    path: "repo/v1.png",
    repository: { rootPath: "repo" },
    before: { source: "blob", oid: kept },
    after: { source: "workingTree" },
  };
  const fetched = () =>
    handed.at(-1)?.before?.status === "fetched" &&
    handed.at(-1)?.after?.status === "fetched";

  host.setVisual(versions, { presentation });
  assert.deepEqual(handed.at(-1), {
    before: { status: "loading" },
    after: { status: "loading" },
  });
  await t.waitFor(() => assert.ok(fetched()));
  assert.deepEqual([...server.requests].sort(), [kept, "repo/v1.png"]);
  assert.equal(handed.at(-1).before.bytes, 6);

  host.setVisual(versions, { recheck: true, presentation });
  await t.waitFor(() => assert.equal(server.requests.length, 3));
  assert.equal(server.requests.at(-1), "repo/v1.png", "a blob is never asked again");

  host.setVisual({ ...versions, before: { source: "blob", oid: gone } }, { presentation });
  await t.waitFor(() => assert.equal(handed.at(-1)?.before?.status, "failed"));
  assert.equal(handed.at(-1).after.status, "fetched", "the other side stays");
  assert.equal(host.state.status, "visual");

  host.setVisual({ ...versions, before: null }, { presentation });
  assert.equal(handed.at(-1).before, null);
});

test("Visual opens a change where its owner says it was read, and a later load keeps the place", async (t) => {
  fileServer(t, { "repo/v2.png": { text: "after", version: "v1", type: "image/png" } });
  const host = previewHost(t, "image");
  const handed = [];
  Object.defineProperty(host, "visualDiffElement", {
    get: () => ({ setComparison: (comparison) => handed.push(comparison) }),
  });
  const versions = { path: "repo/v2.png", before: null, after: { source: "workingTree" } };
  const presentation = { title: "v2.png" };
  const anchor = { page: 1, fraction: 0.3 };

  host.setVisual(versions, { presentation, position: anchor });
  assert.equal(handed.at(-1).position, anchor);
  await t.waitFor(() => assert.equal(handed.at(-1)?.sides.after?.status, "fetched"));
  assert.equal(handed.at(-1).position, undefined, "a side that arrives keeps the place");

  host.setVisual(versions, { presentation, recheck: true });
  assert.equal(handed.at(-1).position, undefined);
  host.setVisual(versions, { presentation, position: { top: 4, left: 0 } });
  assert.equal(handed.at(-1).position, null, "a place another kind of leaf kept opens at the top");
});

test("offers the change choices its owner names and hands a choice back", () => {
  const owner = viewerWith({ status: "visual" });
  const intents = [];
  owner.dispatchEvent = (event) => intents.push([event.type, event.detail]);
  let stopped = false;

  owner.setChangeChoices({
    choices: [
      { value: "diff", label: "Diff" },
      { value: "visual", label: "Visual" },
    ],
    selected: "diff",
  });
  owner.chooseChange({
    detail: { value: "visual" },
    stopPropagation: () => {
      stopped = true;
    },
  });

  assert.equal(owner.changeChoices.selected, "diff");
  assert.equal(owner.changeChoices.choices.length, 2);
  assert.equal(stopped, true);
  assert.deepEqual(intents, [
    ["caffold:file-viewer-change-intent", { representation: "visual" }],
  ]);
});

test("merges the Action Hints and scrolling of Visual and the change choices", () => {
  const pulls = {};
  const visualDiff = {
    actionHintScope(pull) {
      pulls.visual = pull;
      return { targets: [{ id: "mode" }] };
    },

    scrollSurfaceScope(pull) {
      pulls.scroll = pull;
      return { surfaces: [{ id: "visual" }] };
    },
  };
  const changeControl = {
    actionHintScope(pull) {
      pulls.change = pull;
      return { targets: [{ id: "change" }] };
    },
  };
  const owner = viewerWith(
    { status: "visual", presentation: { title: "logo.svg" } },
    { visualDiff, changeControl },
  );
  const actions = { axis: "review.axis", button: "button.activate" };

  assert.deepEqual(
    owner.actionHintScope({ scopeId: "git:viewer", actions }).targets.map(({ id }) => id),
    ["own", "change", "mode"],
  );
  assert.equal(pulls.change.actionId, "review.axis");
  assert.equal(pulls.visual.scopeId, "git:viewer:visual");
  assert.deepEqual(
    owner.scrollSurfaceScope({ scopeId: "git:viewer" }).surfaces.map(({ id }) => id),
    ["own", "visual"],
  );
  assert.equal(pulls.scroll.label, "logo.svg visual");
});

test("keeps the way Visual compares while files change", () => {
  const handed = [];
  const owner = viewerWith({
    status: "visual",
    versions: { before: null, after: null },
  });
  owner.previewFiles = new PreviewFiles(() => {});
  Object.defineProperty(owner, "visualDiffElement", {
    get: () => ({ setComparison: (comparison) => handed.push(comparison) }),
  });

  owner.chooseVisualMode({ detail: { mode: "difference" } });
  owner.drawVisualSides();

  assert.equal(owner.visualMode, "difference");
  assert.deepEqual(
    handed.map(({ mode }) => mode),
    ["difference", "difference"],
  );
});

test("hands its owner the adjacent file the person chose", () => {
  const events = [];
  const viewer = elementStandIn(fileViewer, {
    dispatchEvent: (event) => events.push(event),
  });

  viewer.setAdjacentFiles({
    previous: { path: "/repo/src/a.rs", name: "a.rs", folder: "src" },
    next: undefined,
  });
  assert.deepEqual(viewer.adjacentFiles, {
    previous: { path: "/repo/src/a.rs", name: "a.rs", folder: "src" },
    next: null,
  });

  viewer.openAdjacent({ currentTarget: { dataset: { adjacentPath: "/repo/src/a.rs" } } });
  viewer.openAdjacent({ currentTarget: { dataset: {} } });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "caffold:file-viewer-open-adjacent");
  assert.deepEqual(events[0].detail, { path: "/repo/src/a.rs" });
  assert.equal(events[0].bubbles, true);
  assert.equal(events[0].composed, true);
});
