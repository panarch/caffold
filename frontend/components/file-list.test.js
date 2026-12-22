import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./file-list.js");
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
      dispatchEvent() {},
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

test("revealing a file stops at a removed ancestor without reading or caching its children", async (t) => {
  useWindowTimers(t);
  const owner = elementStandIn(list, {
    tree: { value: null },
    updateComplete: Promise.resolve(),
    requestUpdate() {},
    keyByPath: new Map(),
  });
  const started = Promise.withResolvers();
  const reads = [];
  owner.setDirectory({
    path: "",
    entries: [{ path: "Tickets", name: "Tickets", kind: "directory", supported: true }],
  }, {
    rootPath: "",
    async loadDirectory(path, signal) {
      reads.push(path);
      if (path === "Tickets") {
        started.resolve();
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        signal.throwIfAborted();
      }
      return { path, entries: [] };
    },
  });

  const file = "Tickets/December/seat.pdf";
  owner.setSelectedPath(file);
  const reveal = owner.revealPath(file, { isCurrent: () => true, scroll: true });
  await started.promise;
  owner.updateDirectories([{ path: "", entries: [] }]);
  await reveal;

  assert.deepEqual(reads, ["Tickets"]);
  assert.deepEqual(owner.cachedDirectoryPaths(), [""]);
});

test("the supplied directory source, independently of Git, gives a folder children", () => {
  let model;
  const owner = elementStandIn(list, {
    tree: { value: { setModel(value) { model = value; } } },
    dispatchEvent() {},
    statusByPath: new Map(),
  });
  const directory = {
    path: "",
    entries: [{ name: "Tickets", path: "Tickets", kind: "directory", supported: true }],
  };

  owner.setDirectory(directory, {
    rootPath: "",
    loadDirectory: () => assert.fail("a closed folder is not read"),
  });
  owner.updateTreeModel();
  assert.equal(model.nodes.length, 1);
  assert.equal(model.nodes[0].children.status, "unloaded");
  assert.equal(model.statusColumn, false);

  owner.setDirectory({ ...directory, git: { rootPath: "" } });
  owner.updateTreeModel();
  assert.equal(model.nodes[0].children, undefined);
  assert.equal(model.statusColumn, true);
});

test("unchanged folder refreshes keep the model and a failed read drops stale descendants", async (t) => {
  useWindowTimers(t);
  const models = [];
  const owner = elementStandIn(list, {
    tree: { value: {
      setModel: model => models.push(model),
      setSelectedKey() {},
      expandKeys() {},
      hasKey: () => true,
      isExpanded: () => true,
    } },
    updateComplete: Promise.resolve(),
    keyByPath: new Map(),
    statusByPath: new Map(),
    dispatchEvent() {},
  });
  const folder = path => ({ path, name: path.split("/").at(-1), kind: "directory", supported: true });
  let readable = true;
  owner.setDirectory({ path: "", entries: [folder("Tickets")] }, {
    rootPath: "",
    async loadDirectory(path) {
      if (!readable) throw new Error("Unavailable");
      return { path, entries: path === "Tickets" ? [folder("Tickets/December")] : [] };
    },
  });

  const file = "Tickets/December/seat.pdf";
  owner.setSelectedPath(file);
  await owner.revealPath(file, { isCurrent: () => true, scroll: false });
  assert.deepEqual(owner.cachedDirectoryPaths(), ["", "Tickets", "Tickets/December"]);

  const model = models.at(-1);
  await owner.refreshDirectory("Tickets");
  assert.equal(models.at(-1), model);

  readable = false;
  await owner.refreshDirectory("Tickets");
  assert.deepEqual(owner.cachedDirectoryPaths(), [""]);
  assert.equal(models.at(-1).nodes[0].children.status, "error");
});

function useWindowTimers(t) {
  const previousWindow = globalThis.window;
  globalThis.window = { setTimeout, clearTimeout };
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  });
}
