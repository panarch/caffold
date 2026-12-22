import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./pane-resizer.js");
const resizer = registry.element("caffold-pane-resizer").prototype;
after(() => registry.restore());

test("keeps the start pane within its share of the container and the end minimum", () => {
  const panel = (container, attributes = {}) =>
    Object.assign(Object.create(resizer), {
      parentElement: { getBoundingClientRect: () => ({ width: container }) },
      getAttribute: (name) => attributes[name] ?? null,
      getClientRects: () => [{}],
    });
  const navigation = {
    "start-min": "280",
    "start-max-ratio": "0.5",
    "end-min": "520",
  };

  assert.equal(panel(1920, navigation).clampValue(10_000), 960);
  assert.equal(panel(1280, navigation).clampValue(10_000), 640);
  assert.equal(panel(1000, navigation).clampValue(10_000), 480);
  assert.equal(panel(900, navigation).clampValue(10_000), 380);
  assert.equal(panel(700, navigation).clampValue(10_000), 280);

  assert.equal(panel(1280).clampValue(10_000), 896);
  for (const ratio of ["0", "1.5", "half"]) {
    assert.equal(
      panel(1280, { "start-max-ratio": ratio }).clampValue(10_000),
      896,
    );
  }
});

test("divides the host of the shadow root it sits at the top of", () => {
  const pane = Object.assign(Object.create(resizer), {
    parentElement: null,
    parentNode: { host: { getBoundingClientRect: () => ({ width: 1280 }) } },
    getAttribute: () => null,
    getClientRects: () => [{}],
  });

  assert.equal(pane.clampValue(10_000), 896);
});

test("lets the start pane cover the end pane up to 70% when the end needs no room", () => {
  const pane = Object.assign(Object.create(resizer), {
    parentElement: { getBoundingClientRect: () => ({ width: 900 }) },
    getAttribute: (name) => ({ "start-min": "320", "end-min": "0" })[name] ?? null,
    getClientRects: () => [{}],
  });

  assert.equal(pane.clampValue(10_000), 630);
  assert.equal(pane.clampValue(100), 320);
});

test("applies a changed limit at once and keeps the chosen width", () => {
  const updates = [];
  const attributes = { "start-min": "220", "end-min": "360" };
  const pane = Object.assign(Object.create(resizer), {
    currentValue: 250,
    preferredValue: 250,
    isConnected: true,
    parentElement: { getBoundingClientRect: () => ({ width: 933 }) },
    getAttribute: (name) => attributes[name] ?? null,
    getClientRects: () => [{}],
    setAttribute() {},
    dispatchEvent: (event) => updates.push(event.detail.value),
  });

  attributes["start-min"] = "320";
  pane.attributeChangedCallback("start-min", "220", "320");
  assert.equal(pane.value, 320);

  attributes["start-min"] = "220";
  pane.attributeChangedCallback("start-min", "320", "220");
  assert.equal(pane.value, 250);
  assert.deepEqual(updates, [320, 250]);
});

test("returns to the chosen width when its container widens again", () => {
  let containerWidth = 1280;
  const updates = [];
  const attributes = {
    "start-min": "280",
    "start-max-ratio": "0.5",
    "end-min": "520",
  };
  const pane = Object.assign(Object.create(resizer), {
    currentValue: 380,
    preferredValue: 380,
    parentElement: { getBoundingClientRect: () => ({ width: containerWidth }) },
    getAttribute: (name) => attributes[name] ?? null,
    getClientRects: () => [{}],
    setAttribute() {},
    dispatchEvent: (event) => updates.push(event.detail.value),
  });

  pane.updateValue(500);
  containerWidth = 900;
  pane.handleContainerResize();
  assert.equal(pane.value, 380);

  containerWidth = 1280;
  pane.handleContainerResize();
  assert.equal(pane.value, 500);
  assert.deepEqual(updates, [500, 380, 500]);
});

test("remembers the chosen width under its storage key", () => {
  const previousWindow = globalThis.window;
  const stored = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
    },
  };

  const attributes = {
    "start-default": "380",
    "storage-key": "caffold:pane-width:test",
  };
  const connect = () => {
    const pane = Object.assign(Object.create(resizer), {
      currentValue: 320,
      preferredValue: null,
      parentElement: { getBoundingClientRect: () => ({ width: 1280 }) },
      getAttribute: (name) => attributes[name] ?? null,
      getClientRects: () => [{}],
      matches: () => false,
      setAttribute() {},
      dispatchEvent() {},
    });
    pane.restorePreferredValue();
    return pane;
  };

  try {
    const first = connect();
    assert.equal(first.value, 380);

    first.adjustFromKeyboard({
      key: "ArrowRight",
      shiftKey: false,
      preventDefault() {},
    });
    assert.equal(stored.get("caffold:pane-width:test"), "404");
    assert.equal(connect().value, 404);

    globalThis.window = {
      get localStorage() {
        throw new Error("Storage is unavailable");
      },
    };
    first.restorePreferredValue();
    assert.equal(first.value, 404);
  } finally {
    globalThis.window = previousWindow;
  }
});

test("remembers the collapsed choice under its own key, apart from the width", () => {
  const previousWindow = globalThis.window;
  const stored = new Map([["caffold:pane-width:test", "404"]]);
  globalThis.window = {
    localStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
    },
  };

  const attributes = {
    "storage-key": "caffold:pane-width:test",
    "collapsed-storage-key": "caffold:pane-collapsed:test",
  };
  const connect = () => {
    const pane = Object.assign(Object.create(resizer), {
      currentValue: 320,
      preferredValue: null,
      collapsedPreference: false,
      parentElement: { getBoundingClientRect: () => ({ width: 1280 }) },
      getAttribute: (name) => attributes[name] ?? null,
      getClientRects: () => [{}],
      setAttribute() {},
      dispatchEvent() {},
    });
    pane.restorePreferredValue();
    pane.restoreCollapsed();
    return pane;
  };

  try {
    const first = connect();
    assert.equal(first.collapsed, false);
    first.setCollapsed(true);
    assert.equal(stored.get("caffold:pane-collapsed:test"), "true");
    assert.equal(stored.get("caffold:pane-width:test"), "404");

    const second = connect();
    assert.equal(second.collapsed, true);
    assert.equal(second.value, 404);
    second.setCollapsed(false);
    assert.equal(connect().collapsed, false);

    stored.set("caffold:pane-collapsed:test", "maybe");
    assert.equal(connect().collapsed, false);

    globalThis.window = {
      get localStorage() {
        throw new Error("Storage is unavailable");
      },
    };
    second.setCollapsed(true);
    assert.equal(second.collapsed, true);
    second.restoreCollapsed();
    assert.equal(second.collapsed, true);
  } finally {
    globalThis.window = previousWindow;
  }
});
