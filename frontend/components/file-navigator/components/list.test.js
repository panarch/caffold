import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./list.js");
const list = registry.element("caffold-file-list").prototype;
after(() => registry.restore());

test("merges its Refresh files with the tree it draws and passes the pull down", () => {
  const clipRoot = {};
  const received = {};
  const tree = {
    actionHintScope(pull) {
      received.actions = pull;
      return { targets: [{ id: "review:files:file:a.js" }] };
    },
    scrollSurfaceScope(pull) {
      received.scroll = pull;
      return { surfaces: [{ id: "review:files:scroll" }] };
    },
  };
  const owner = elementStandIn(list, {
    state: { status: "ready" },
    tree: { value: tree },
    hints: {
      scope: () => ({ targets: [{ id: "review:files:refresh" }] }),
    },
    surfaces: { scope: () => ({ surfaces: [] }) },
  });
  const actions = {
    file: "navigation.file.open",
    disclosure: "disclosure.toggle",
    refresh: "button.activate",
  };

  const scope = owner.actionHintScope({
    scopeId: "review:files",
    actions,
    clipRoots: [clipRoot],
  });
  assert.deepEqual(scope.targets.map(({ id }) => id), [
    "review:files:refresh",
    "review:files:file:a.js",
  ]);
  assert.deepEqual(received.actions, {
    scopeId: "review:files",
    actions,
    clipRoots: [owner, clipRoot],
  });

  const scrollScope = owner.scrollSurfaceScope({ scopeId: "review:files" });
  assert.deepEqual(scrollScope.surfaces.map(({ id }) => id), [
    "review:files:scroll",
  ]);
  assert.deepEqual(received.scroll, {
    scopeId: "review:files",
    label: "Files",
    clipRoots: [owner],
  });

  owner.state = { status: "loading" };
  assert.deepEqual(owner.actionHintScope({ scopeId: "review:files", actions }).targets.map(({ id }) => id), [
    "review:files:refresh",
  ]);
});

test("marks a repository's changed files, and each folder by the changes under it", () => {
  const entry = (path, kind = "file") => ({
    name: path.split("/").at(-1),
    path,
    kind,
    supported: true,
  });
  const listing = (path, entries, git) => ({ path, entries, git });
  const changes = [
    { path: "repo/src/app.ts", status: "M" },
    { path: "repo/src/new.ts", status: "A" },
    { path: "repo/docs/old.md", status: "D" },
  ];
  const drawn = (directory, treeState) => {
    let model = null;
    const owner = elementStandIn(list, {
      state: { status: "ready", directory },
      treeState,
      tree: { value: { setModel: (value) => { model = value; } } },
      keyByPath: new Map(),
      selectedPath: "",
    });
    owner.setChanges(changes);
    const statusByPath = {};
    const visit = (nodes) => {
      for (const node of nodes) {
        statusByPath[node.path] = node.status;
        if (node.children?.status === "ready") {
          visit(node.children.nodes);
        }
      }
    };
    visit(model.nodes);
    return { statusColumn: model.statusColumn, statusByPath };
  };

  const git = { rootPath: "repo" };
  const root = listing("repo", [
    entry("repo/docs", "directory"),
    entry("repo/src", "directory"),
    entry("repo/README.md"),
  ], git);
  const src = listing("repo/src", [entry("repo/src/app.ts"), entry("repo/src/new.ts")], git);
  assert.deepEqual(drawn(root, {
    rootPath: "repo",
    cache: new Map([["repo", root], ["repo/src", src]]),
    loading: new Set(),
    errors: new Map(),
    timers: new Map(),
    requests: new Map(),
    pendingExpandedPaths: new Set(),
  }), {
    statusColumn: true,
    statusByPath: {
      "": undefined,
      "repo/docs": "D",
      "repo/src": "M",
      "repo/src/app.ts": "M",
      "repo/src/new.ts": "A",
      "repo/README.md": undefined,
    },
  });

  const outside = listing("repo/src", [entry("repo/src/app.ts")], null);
  assert.deepEqual(drawn(outside, null), {
    statusColumn: false,
    statusByPath: { repo: undefined, "repo/src/app.ts": undefined },
  });
});
