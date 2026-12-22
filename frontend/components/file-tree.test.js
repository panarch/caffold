import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
const { buildFileTreeNodes } = await import("./file-tree.js");
const fileTree = registry.element("caffold-file-tree").prototype;
const previousResizeObserver = globalThis.ResizeObserver;
after(() => {
  registry.restore();
  if (previousResizeObserver === undefined) {
    delete globalThis.ResizeObserver;
  } else {
    globalThis.ResizeObserver = previousResizeObserver;
  }
});

const file = (path) => ({
  key: `file:${path}`,
  kind: "file",
  name: path.split("/").at(-1),
  path,
});

const directory = (path, nodes) => ({
  key: `directory:${path}`,
  kind: "directory",
  name: path.split("/").at(-1),
  path,
  children: { status: "ready", nodes },
});

const group = (name, order, nodes) => ({
  key: `group:${name}`,
  kind: "group",
  name,
  order,
  children: { status: "ready", nodes },
});

test("lists every file in the order of its rows, closed directories included", () => {
  const nodes = [
    group("Staged", 1, [file("a.rs")]),
    group("Unstaged", 0, [
      file("b.rs"),
      directory("src", [file("src/z.rs"), file("src/a.rs")]),
      directory("unread", undefined),
      file("a.rs"),
    ]),
  ];
  const tree = (mode) =>
    elementStandIn(fileTree, {
      nodes,
      expandedKeys: new Set(),
      hiddenEntriesLast: false,
      globalFileSortMode: mode,
      getAttribute: () => null,
    });

  assert.deepEqual(tree("folders-first").filePathsInOrder(), [
    "src/a.rs",
    "src/z.rs",
    "a.rs",
    "b.rs",
    "a.rs",
  ]);
  assert.deepEqual(tree("name").filePathsInOrder(), [
    "a.rs",
    "b.rs",
    "src/a.rs",
    "src/z.rs",
    "a.rs",
  ]);
});

test("restores a folded list's place in the frame it first has a size", () => {
  const { tree, scroller, sizes } = foldedList();
  tree.restoreScroll({ top: 120, left: 8 });

  sizes.report();
  assert.deepEqual([scroller.scrollTop, scroller.scrollLeft], [0, 0]);

  scroller.clientHeight = 200;
  sizes.report();
  assert.deepEqual([scroller.scrollTop, scroller.scrollLeft], [120, 8]);
  assert.equal(sizes.watching(), 0);
});

test("gives each built directory the letter of the changes it holds", () => {
  const change = (path, status) => ({ key: path, kind: "file", path, status });
  const nodes = buildFileTreeNodes([
    change("app/voice/model.ts", "A"),
    change("app/voice/recorder.ts", "added"),
    change("app/main.ts", "M"),
    change("docs/old/guide.md", "D"),
    change("docs/old/faq.md", "D"),
    change("src/merge/deep/conflict.rs", "U"),
    change("src/merge/state.rs", "A"),
  ]);

  const statusByDirectory = {};
  const visit = (items) => {
    for (const node of items) {
      if (node.kind === "directory") {
        statusByDirectory[node.path] = node.status;
        visit(node.children.nodes);
      }
    }
  };
  visit(nodes);

  assert.deepEqual(statusByDirectory, {
    app: "M",
    "app/voice": "A",
    docs: "D",
    "docs/old": "D",
    src: "U",
    "src/merge": "U",
    "src/merge/deep": "U",
  });
});

// A tree whose scrollport has no size yet, as in a folded drawer, and the
// ResizeObservers watching it; `report` delivers a size report as the browser
// does after layout.
function foldedList() {
  const scroller = { clientHeight: 0, scrollTop: 0, scrollLeft: 0 };
  const watching = new Set();
  globalThis.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
    }

    observe() {
      watching.add(this);
    }

    disconnect() {
      watching.delete(this);
    }
  };

  const tree = elementStandIn(fileTree, {
    scrollport: { value: scroller },
    pendingScrollRestore: null,
    visibleScrollObserver: null,
    requestedRevealKey: null,
  });
  return {
    tree,
    scroller,
    sizes: {
      report: () => {
        for (const observer of [...watching]) observer.callback([]);
      },
      watching: () => watching.size,
    },
  };
}
