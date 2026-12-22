import assert from "node:assert/strict";
import test, { after } from "node:test";

class FakeShadowRoot {}
const previousShadowRoot = globalThis.ShadowRoot;
globalThis.ShadowRoot = FakeShadowRoot;
const { containsAcrossShadowRoots } = await import("./shadow-roots.js");

after(() => restoreGlobal("ShadowRoot", previousShadowRoot));

test("counts what a shadow root holds as inside its host", () => {
  const page = node(null);
  const host = node(page);
  const root = shadowRoot(host);
  const inner = node(root);

  assert.equal(containsAcrossShadowRoots(page, inner), true);
  assert.equal(containsAcrossShadowRoots(host, inner), true);
  assert.equal(containsAcrossShadowRoots(inner, host), false);
});

test("counts what a slot shows as inside the slot and what holds it", () => {
  const owner = node(null);
  const component = node(owner);
  const root = shadowRoot(component);
  const modal = node(root);
  const slot = node(modal);
  const shown = node(component);
  shown.assignedSlot = slot;
  const deep = node(shown);
  const unslotted = node(component);

  assert.equal(containsAcrossShadowRoots(modal, shown), true);
  assert.equal(containsAcrossShadowRoots(modal, deep), true);
  assert.equal(containsAcrossShadowRoots(owner, deep), true);
  assert.equal(containsAcrossShadowRoots(modal, unslotted), false);
  assert.equal(containsAcrossShadowRoots(component, unslotted), true);
});

test("finds nothing for a missing node", () => {
  assert.equal(containsAcrossShadowRoots(node(null), null), false);
  assert.equal(containsAcrossShadowRoots(node(null), undefined), false);
});

// A node in one tree: `contains` and `getRootNode` stop where the tree ends,
// as the DOM's do at a shadow root.
function node(parentNode) {
  return {
    parentNode,

    contains(other) {
      for (let current = other; current; current = current.parentNode) {
        if (current === this) {
          return true;
        }
      }
      return false;
    },

    getRootNode() {
      let current = this;
      while (current.parentNode) {
        current = current.parentNode;
      }
      return current;
    },
  };
}

function shadowRoot(host) {
  return Object.assign(new FakeShadowRoot(), node(null), { host });
}

function restoreGlobal(name, value) {
  if (value === undefined) {
    delete globalThis[name];
  } else {
    globalThis[name] = value;
  }
}
