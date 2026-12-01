import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./changes-tree.js");
const changesTree = registry.element("caffold-commit-changes-tree").prototype;
after(() => registry.restore());

test("puts Back to log before the file and disclosure semantics it forwards to its File Tree", () => {
  const back = { id: "git:commit:files:parent" };
  const target = { id: "directory-src" };
  let ownOptions = null;
  let options = null;
  const tree = {
    actionHintScope(input) {
      options = input;
      return { targets: [target] };
    },
  };
  const owner = {
    hidden: false,
    state: { status: "ready" },
    selectedPath: "src/a.js",
    fileTree: () => tree,
    hints: {
      scope(input) {
        ownOptions = input;
        return { blocked: false, targets: [back], mutationRoots: [owner], scrollRoots: [] };
      },
    },
  };
  const clipRoot = {};

  const actions = {
    parent: "navigation.parent",
    file: "navigation.file.open",
    disclosure: "disclosure.toggle",
  };
  const pull = { scopeId: "git:commit:files", actions, clipRoots: [clipRoot] };

  assert.deepEqual(changesTree.actionHintScope.call(owner, pull).targets, [back, target]);
  assert.deepEqual(ownOptions, { scopeId: "git:commit:files", actions, clipRoots: [owner, clipRoot] });
  assert.deepEqual(options, { scopeId: "git:commit:files", actions, clipRoots: [owner, clipRoot] });

  owner.state = { status: "loading" };
  assert.deepEqual(changesTree.actionHintScope.call(owner, pull).targets, [back]);
});
