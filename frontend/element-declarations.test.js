import assert from "node:assert/strict";
import test, { after } from "node:test";

const previousNode = globalThis.Node;
globalThis.Node = { DOCUMENT_POSITION_PRECEDING: 2 };
const { ElementDeclarations } = await import("./element-declarations.js");

after(() => restoreGlobal("Node", previousNode));

test("lists declarations in document order, whatever order they arrived in", () => {
  const tree = documentTree();
  const owner = tree.element(null);
  const first = tree.element(owner);
  const second = tree.element(owner);
  const declarations = new ElementDeclarations(owner);
  declarations.add({}, { element: second, value: "second" });
  declarations.add({}, { element: first, value: "first" });

  assert.deepEqual(
    declarations.list().map((entry) => entry.value),
    ["first", "second"],
  );
});

test("puts what is declared inside a modal or popover with the nearest one", () => {
  const tree = documentTree();
  const outerRoot = tree.element(null);
  const owner = tree.element(outerRoot);
  const trigger = tree.element(owner);
  const popover = tree.element(owner);
  const item = tree.element(popover);
  const roots = new ElementDeclarations(owner, { contextRoots: true });
  roots.add({}, { element: outerRoot, value: null });
  roots.add({}, { element: popover, value: null });
  const declarations = new ElementDeclarations(owner);
  declarations.add({}, { element: trigger, value: "trigger" });
  declarations.add({}, { element: item, value: "item" });

  const values = (entries) => entries.map((entry) => entry.value);
  assert.deepEqual(values(declarations.list()), ["trigger"]);
  assert.deepEqual(values(declarations.list(outerRoot)), ["trigger"]);
  assert.deepEqual(values(declarations.list(popover)), ["item"]);
  assert.deepEqual(values(declarations.list(null)), []);
});

test("forgets a declaration once its element is no longer drawn", () => {
  const tree = documentTree();
  const owner = tree.element(null);
  const declarations = new ElementDeclarations(owner);
  const key = {};
  declarations.add(key, { element: tree.element(owner), value: "kept" });
  declarations.add(key, { element: tree.element(owner), value: "redrawn" });

  assert.deepEqual(
    declarations.list().map((entry) => entry.value),
    ["redrawn"],
  );

  declarations.remove(key);
  assert.deepEqual(declarations.list(), []);
});

test("puts what a component shows through a slot with the modal around that slot", () => {
  const tree = documentTree();
  const owner = tree.element(null);
  const component = tree.element(owner);
  // The modal sits in the component's shadow root; the slot inside it shows
  // what the owner put in the component.
  const modal = tree.element(null);
  modal.getRootNode = () => ({ host: component });
  const slot = tree.element(modal);
  const shown = tree.element(component);
  shown.assignedSlot = slot;
  const roots = new ElementDeclarations(component, { contextRoots: true });
  roots.add({}, { element: modal, value: null });
  const declarations = new ElementDeclarations(owner);
  declarations.add({}, { element: shown, value: "shown" });

  assert.deepEqual(
    declarations.list(modal).map((entry) => entry.value),
    ["shown"],
  );
  assert.deepEqual(declarations.list(null), []);
});

// Elements that know their parent and their place in document order.
function documentTree() {
  let order = 0;
  return {
    element(parentElement) {
      const index = order++;
      return {
        parentElement,
        index,
        compareDocumentPosition(other) {
          return other.index < index ? 2 : 4;
        },
      };
    },
  };
}

function restoreGlobal(name, value) {
  if (value === undefined) {
    delete globalThis[name];
  } else {
    globalThis[name] = value;
  }
}
