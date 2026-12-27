import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "./tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
const previousElement = globalThis.Element;
const previousShadowRoot = globalThis.ShadowRoot;
globalThis.Element = globalThis.HTMLElement;
const { KeyboardNavigationController } = await import("./keyboard-navigation.js");
const {
  KEYBOARD_NAVIGATION_EVENT,
  KEYBOARD_NAVIGATION_NODE,
} = await import("./keyboard-navigation/control.js");
globalThis.ShadowRoot = class TestShadowRoot {};
after(() => {
  restoreGlobal("Element", previousElement);
  restoreGlobal("ShadowRoot", previousShadowRoot);
  registry.restore();
});

test("one transition authority keeps Hint, selection, and active Scroll exclusive", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    assert.equal(controller.controlNode(), KEYBOARD_NAVIGATION_NODE.NORMAL);
    assert.equal(
      controller.applyTransition(KEYBOARD_NAVIGATION_EVENT.HINT_STARTED).next,
      KEYBOARD_NAVIGATION_NODE.HINT,
    );
    assert.equal(
      controller.applyTransition(KEYBOARD_NAVIGATION_EVENT.SCROLL_STARTED),
      null,
    );
    controller.applyTransition(KEYBOARD_NAVIGATION_EVENT.HINT_CANCELLED);

    controller.applyTransition(
      KEYBOARD_NAVIGATION_EVENT.SCROLL_SELECTION_STARTED,
    );
    assert.equal(
      controller.controlNode(),
      KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING,
    );
    controller.applyTransition(
      KEYBOARD_NAVIGATION_EVENT.SCROLL_SURFACE_SELECTED,
    );
    assert.equal(
      controller.controlNode(),
      KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE,
    );
    assert.equal(
      controller.applyTransition(KEYBOARD_NAVIGATION_EVENT.HINT_STARTED),
      null,
    );
    controller.applyTransition(KEYBOARD_NAVIGATION_EVENT.SCROLL_CANCELLED);
    assert.equal(controller.controlNode(), KEYBOARD_NAVIGATION_NODE.NORMAL);
  } finally {
    restoreDom();
  }
});

test("question mark opens one global shortcut dialog and restores its opener", () => {
  const restoreDom = installEventGlobals();
  try {
    const dialog = keyboardShortcutDialog();
    const controller = createController({ shortcutDialog: dialog });
    const opener = element({
      isConnected: true,
      focus(options) {
        assert.deepEqual(options, { preventScroll: true });
        document.activeElement = opener;
      },
    });
    document.activeElement = opener;

    const open = keyEvent("?");
    open.target = opener;
    controller.handleKeydown(open);
    assert.equal(open.prevented, true);
    assert.equal(open.stopped, true);
    assert.equal(dialog.openCalls, 1);
    assert.equal(controller.controlNode(), KEYBOARD_NAVIGATION_NODE.NORMAL);
    assert.equal(controller.workspace.dataset.keyboardShortcutHelp, "open");

    document.activeElement = dialog;
    const close = keyEvent("?");
    close.target = dialog;
    controller.handleKeydown(close);
    assert.equal(close.prevented, true);
    assert.equal(dialog.closeCalls, 1);
    assert.equal(controller.shortcutSession, null);
    assert.equal(document.activeElement, opener);
    assert.equal(
      controller.workspace.dataset.keyboardShortcutHelpLastExit,
      "keyboard",
    );
  } finally {
    restoreDom();
  }
});

test("shortcut help stays native in editing and ignores unsafe key variants", () => {
  const restoreDom = installEventGlobals();
  try {
    const dialog = keyboardShortcutDialog();
    const controller = createController({ shortcutDialog: dialog });
    const input = element({
      isConnected: true,
      matches: (selector) => selector.includes("input:not"),
    });
    document.activeElement = input;
    for (const event of [
      keyEvent("?"),
      keyEvent("?", { repeat: true }),
      keyEvent("?", { ctrlKey: true }),
      { ...keyEvent("?"), isComposing: true },
    ]) {
      event.target = input;
      controller.handleKeydown(event);
      assert.equal(event.prevented, false);
    }
    assert.equal(dialog.openCalls, 0);

    document.activeElement = null;
    const repeated = keyEvent("?", { repeat: true });
    controller.handleKeydown(repeated);
    assert.equal(dialog.openCalls, 0);
    const modified = keyEvent("?", { ctrlKey: true });
    controller.handleKeydown(modified);
    assert.equal(dialog.openCalls, 0);
  } finally {
    restoreDom();
  }
});

test("shortcut help replaces every active keyboard mode before it opens", () => {
  const restoreDom = installEventGlobals();
  try {
    for (const node of [
      KEYBOARD_NAVIGATION_NODE.HINT,
      KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING,
      KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE,
    ]) {
      const order = [];
      const dialog = keyboardShortcutDialog({
        onOpen: () => order.push("open-help"),
      });
      const controller = createController({ shortcutDialog: dialog });
      controller.storedNode = node;
      controller.cancelStoredMode = (reason, options) => {
        assert.equal(reason, "shortcut-help");
        assert.deepEqual(options, { restoreFocus: false });
        order.push(`close-${node}`);
        controller.storedNode = null;
        return true;
      };

      const event = keyEvent("?");
      controller.handleKeydown(event);
      assert.deepEqual(order, [`close-${node}`, "open-help"]);
      assert.equal(controller.storedNode, null);
      assert.equal(controller.closeShortcutHelp("test", { restoreFocus: false }), true);
    }
  } finally {
    restoreDom();
  }
});

test("question mark closes shortcut help from a mode started inside it", () => {
  const restoreDom = installEventGlobals();
  try {
    for (const node of [
      KEYBOARD_NAVIGATION_NODE.HINT,
      KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING,
      KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE,
    ]) {
      const dialog = keyboardShortcutDialog();
      const controller = createController({ shortcutDialog: dialog });
      assert.equal(controller.startShortcutHelp(), true);
      controller.storedNode = node;
      const cancelled = [];
      controller.cancelStoredMode = (reason, options) => {
        cancelled.push([reason, options]);
        controller.storedNode = null;
        return true;
      };

      const event = keyEvent("?");
      controller.handleKeydown(event);

      assert.equal(event.prevented, true, node);
      assert.deepEqual(cancelled, [["keyboard", { restoreFocus: false }]]);
      assert.equal(controller.shortcutSession, null);
      assert.equal(dialog.closeCalls, 1);
      assert.equal(dialog.openCalls, 1);
    }
  } finally {
    restoreDom();
  }
});

test("route, setting, and disconnect cleanup close shortcut help", () => {
  const restoreDom = installEventGlobals();
  try {
    const dialog = keyboardShortcutDialog();
    const controller = createController({ shortcutDialog: dialog });

    assert.equal(controller.startShortcutHelp(), true);
    controller.routeWillChange();
    assert.equal(controller.shortcutSession, null);

    assert.equal(controller.startShortcutHelp(), true);
    controller.boundSettingsChange({
      detail: { settings: { actionHintsEnabled: false } },
    });
    assert.equal(controller.shortcutSession, null);

    controller.connect();
    assert.equal(controller.startShortcutHelp(), true);
    controller.disconnect();
    assert.equal(controller.shortcutSession, null);
    assert.equal(dialog.closeCalls, 3);
  } finally {
    restoreDom();
  }
});

test("the conversation switcher key opens its surface and enters Hint once it has drawn", () => {
  const restoreDom = installEventGlobals();
  try {
    const order = [];
    const controller = createController({
      openConversationSwitcher: () => {
        order.push("open-switcher");
        return true;
      },
    });
    controller.actionHints.prepareSnapshot = () => ({
      targets: [{ id: "conversation-switcher:one" }],
    });
    controller.actionHints.startSession = () => {
      order.push("start-hints");
      return true;
    };

    const event = keyEvent("T");
    controller.handleKeydown(event);

    assert.deepEqual(order, ["open-switcher"]);
    assert.equal(event.prevented, true);
    assert.equal(event.stopped, true);
    assert.equal(controller.controlNode(), KEYBOARD_NAVIGATION_NODE.NORMAL);

    nextFrame();
    assert.deepEqual(order, ["open-switcher", "start-hints"]);
    assert.equal(controller.controlNode(), KEYBOARD_NAVIGATION_NODE.HINT);
  } finally {
    restoreDom();
  }
});

test("a refused conversation switcher leaves the key to the page", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController({ openConversationSwitcher: () => false });
    controller.actionHints.prepareSnapshot = () => {
      throw new Error("A refused switcher must not collect a Hint session.");
    };

    const event = keyEvent("T");
    controller.handleKeydown(event);

    assert.equal(event.prevented, false);
    assert.equal(controller.controlNode(), KEYBOARD_NAVIGATION_NODE.NORMAL);
  } finally {
    restoreDom();
  }
});

test("the conversation switcher key stays native in editing and ignores unsafe variants", () => {
  const restoreDom = installEventGlobals();
  try {
    let opened = 0;
    const controller = createController({
      openConversationSwitcher: () => {
        opened += 1;
        return true;
      },
    });
    const input = element({
      isConnected: true,
      matches: (selector) => selector.includes("input:not"),
    });
    document.activeElement = input;
    for (const event of [
      keyEvent("T"),
      keyEvent("T", { repeat: true }),
      keyEvent("T", { metaKey: true }),
      { ...keyEvent("T"), isComposing: true },
    ]) {
      event.target = input;
      controller.handleKeydown(event);
      assert.equal(event.prevented, false);
    }

    document.activeElement = null;
    for (const event of [
      keyEvent("T", { repeat: true }),
      keyEvent("T", { ctrlKey: true }),
      keyEvent("T", { altKey: true }),
      { ...keyEvent("T"), isComposing: true },
    ]) {
      controller.handleKeydown(event);
      assert.equal(event.prevented, false);
    }
    assert.equal(opened, 0);
  } finally {
    restoreDom();
  }
});

test("the conversation switcher key belongs to whichever keyboard mode already owns input", () => {
  const restoreDom = installEventGlobals();
  try {
    for (const node of [
      KEYBOARD_NAVIGATION_NODE.HINT,
      KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING,
      KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE,
    ]) {
      let opened = 0;
      const controller = createController({
        openConversationSwitcher: () => {
          opened += 1;
          return true;
        },
      });
      controller.handleSelectionKeydown = () => {};
      controller.handleActiveKeydown = () => {};
      controller.actionHints.handleHintKeydown = () => {};
      controller.storedNode = node;

      controller.handleKeydown(keyEvent("T"));

      assert.equal(opened, 0, node);
      assert.equal(controller.storedNode, node);
    }
  } finally {
    restoreDom();
  }
});

test("the conversation switcher key waits while shortcut help is open", () => {
  const restoreDom = installEventGlobals();
  try {
    let opened = 0;
    const controller = createController({
      shortcutDialog: keyboardShortcutDialog(),
      openConversationSwitcher: () => {
        opened += 1;
        return true;
      },
    });
    assert.equal(controller.startShortcutHelp(), true);

    const event = keyEvent("T");
    controller.handleKeydown(event);

    assert.equal(opened, 0);
    assert.equal(event.prevented, false);
  } finally {
    restoreDom();
  }
});

test("key combinations act while typing and with keyboard navigation off", () => {
  const restoreDom = installEventGlobals();
  try {
    const acted = [];
    const controller = createController({
      toggleTerminal: () => acted.push("terminal") > 0,
      toggleSidePane: () => acted.push("side pane") > 0,
      readSettings: () => ({ actionHintsEnabled: false }),
    });
    const input = element({
      isConnected: true,
      matches: (selector) => selector.includes("input:not"),
    });
    document.activeElement = input;

    for (const event of [
      keyEvent("`", { code: "Backquote", ctrlKey: true }),
      // A Korean input source types ₩ on the same physical key.
      keyEvent("₩", { code: "Backquote", ctrlKey: true }),
      keyEvent("j", { code: "KeyJ", metaKey: true }),
      keyEvent("b", { code: "KeyB", metaKey: true }),
      { ...keyEvent("B", { code: "KeyB", ctrlKey: true }), shiftKey: true },
    ]) {
      event.target = input;
      controller.handleKeydown(event);
      assert.equal(event.prevented, true, event.code);
      assert.equal(event.stopped, true, event.code);
    }
    assert.deepEqual(acted, [
      "terminal",
      "terminal",
      "terminal",
      "side pane",
      "side pane",
    ]);
  } finally {
    restoreDom();
  }
});

test("key combinations are left alone for variants, composition, open overlays, and refusals", () => {
  const restoreDom = installEventGlobals();
  try {
    let acted = 0;
    let accept = true;
    const act = () => {
      acted += 1;
      return accept;
    };
    const controller = createController({ toggleTerminal: act, toggleSidePane: act });
    const variants = [
      keyEvent("`", { code: "Backquote" }),
      keyEvent("`", { code: "Backquote", ctrlKey: true, repeat: true }),
      keyEvent("`", { code: "Backquote", ctrlKey: true, metaKey: true }),
      keyEvent("`", { code: "Backquote", ctrlKey: true, altKey: true }),
      { ...keyEvent("~", { code: "Backquote", ctrlKey: true }), shiftKey: true },
      { ...keyEvent("`", { code: "Backquote", ctrlKey: true }), isComposing: true },
      keyEvent("`", { code: "Quote", ctrlKey: true }),
      // The shell's own Ctrl+B and Ctrl+J stay with the shell.
      keyEvent("b", { code: "KeyB", ctrlKey: true }),
      keyEvent("j", { code: "KeyJ", ctrlKey: true }),
      { ...keyEvent("J", { code: "KeyJ", metaKey: true }), shiftKey: true },
    ];
    for (const event of variants) {
      controller.handleKeydown(event);
      assert.equal(event.prevented, false, event.code);
    }
    assert.equal(acted, 0);

    controller.compositionActive = true;
    controller.handleKeydown(keyEvent("b", { code: "KeyB", metaKey: true }));
    controller.compositionActive = false;
    assert.equal(acted, 0);

    for (const overlay of ["popover", "modal"]) {
      document[overlay] = element();
      const event = keyEvent("j", { code: "KeyJ", metaKey: true });
      controller.handleKeydown(event);
      assert.equal(event.prevented, false, overlay);
      document[overlay] = null;
    }
    assert.equal(acted, 0);

    accept = false;
    const refused = keyEvent("b", { code: "KeyB", metaKey: true });
    controller.handleKeydown(refused);
    assert.equal(acted, 1);
    assert.equal(refused.prevented, false);
  } finally {
    restoreDom();
  }
});

test("a popover outside the workspace blocks key combinations only with focus inside", () => {
  const restoreDom = installEventGlobals();
  try {
    let toggles = 0;
    const controller = createController({
      toggleTerminal: () => {
        toggles += 1;
        return true;
      },
    });
    const button = element();
    const field = element({
      matches: (selector) => selector.includes("textarea"),
    });
    document.popover = element({
      matches: (selector) =>
        selector === ":focus-within" &&
        (document.activeElement === button || document.activeElement === field),
    });
    controller.workspace.contains = () => false;

    const outside = keyEvent("j", { code: "KeyJ", metaKey: true });
    controller.handleKeydown(outside);
    assert.equal(outside.prevented, true);
    assert.equal(toggles, 1);

    document.activeElement = button;
    const inside = keyEvent("j", { code: "KeyJ", metaKey: true });
    controller.handleKeydown(inside);
    assert.equal(inside.prevented, false);
    assert.equal(toggles, 1);

    document.activeElement = field;
    const typing = keyEvent("j", { code: "KeyJ", metaKey: true });
    typing.target = field;
    controller.handleKeydown(typing);
    assert.equal(typing.prevented, false);
    assert.equal(toggles, 1);
  } finally {
    restoreDom();
  }
});

test("a field being typed in keeps the key combinations past an open popover, not past a modal dialog", () => {
  const restoreDom = installEventGlobals();
  try {
    let acted = 0;
    const controller = createController({
      toggleTerminal: () => {
        acted += 1;
        return true;
      },
    });
    const field = element({
      isConnected: true,
      matches: (selector) => selector.includes("textarea"),
    });
    document.activeElement = field;
    document.popover = element();

    const typing = keyEvent("j", { code: "KeyJ", metaKey: true });
    typing.target = field;
    controller.handleKeydown(typing);
    assert.equal(acted, 1);
    assert.equal(typing.prevented, true);

    document.activeElement = null;
    const away = keyEvent("j", { code: "KeyJ", metaKey: true });
    controller.handleKeydown(away);
    assert.equal(acted, 1, "away from a field the popover keeps the keyboard");

    document.activeElement = field;
    document.modal = element();
    const underDialog = keyEvent("j", { code: "KeyJ", metaKey: true });
    underDialog.target = field;
    controller.handleKeydown(underDialog);
    assert.equal(acted, 1, "a modal dialog keeps the keyboard from its fields too");
  } finally {
    restoreDom();
  }
});

test("the Action Hint combination shows actions wherever F would, even while typing", () => {
  const restoreDom = installEventGlobals();
  try {
    let started = 0;
    const controller = createController({
      readSettings: () => ({ actionHintsEnabled: false }),
    });
    controller.actionHints.prepareSnapshot = () => ({
      targets: [{ id: "terminal:kill" }],
    });
    controller.actionHints.startSession = () => {
      started += 1;
      return true;
    };
    const input = element({
      isConnected: true,
      matches: (selector) => selector.includes("input:not"),
    });
    document.activeElement = input;
    assert.equal(controller.controlNode(), KEYBOARD_NAVIGATION_NODE.EDITING);

    const typing = { ...keyEvent("F", { code: "KeyF", ctrlKey: true }), shiftKey: true };
    typing.target = input;
    controller.handleKeydown(typing);
    assert.equal(typing.prevented, true);
    assert.equal(controller.controlNode(), KEYBOARD_NAVIGATION_NODE.HINT);
    controller.applyTransition(KEYBOARD_NAVIGATION_EVENT.HINT_CANCELLED);

    // An open dialog keeps its own actions within reach.
    document.activeElement = null;
    document.modal = element();
    const inDialog = { ...keyEvent("ㄹ", { code: "KeyF", metaKey: true }), shiftKey: true };
    controller.handleKeydown(inDialog);
    assert.equal(inDialog.prevented, true);
    assert.equal(started, 2);
    controller.applyTransition(KEYBOARD_NAVIGATION_EVENT.HINT_CANCELLED);
    document.modal = null;

    // With no action to show, the key stays with the page.
    controller.actionHints.prepareSnapshot = () => null;
    const nothing = { ...keyEvent("F", { code: "KeyF", ctrlKey: true }), shiftKey: true };
    controller.handleKeydown(nothing);
    assert.equal(nothing.prevented, false);
    assert.equal(started, 2);
    assert.equal(controller.controlNode(), KEYBOARD_NAVIGATION_NODE.NORMAL);
  } finally {
    restoreDom();
  }
});

test("coordinator alone owns the document key listeners and releases all inputs", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    controller.connect();
    assert.equal(document.listenerCount("keydown"), 2);
    assert.equal(controller.actionHints.connected, true);
    assert.equal(controller.workspace.listenerCount("compositionstart"), 1);
    assert.equal(window.listenerCount("caffold:settings-change"), 1);

    controller.disconnect();
    assert.equal(document.listenerCount(), 0);
    assert.equal(controller.workspace.listenerCount(), 0);
    assert.equal(window.listenerCount(), 0);
    assert.equal(controller.actionHints.connected, false);
  } finally {
    restoreDom();
  }
});

test("entry uses 0, 1, many policy with selectors in workspace and modal", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const context = { kind: "workspace", blocked: false };
    controller.resolveInteractionContext = () => context;
    controller.beginActive = () => true;
    controller.beginSelection = () => true;

    controller.captureScrollSnapshot = () => ({ context, surfaces: [] });
    assert.equal(controller.startScroll(), false);
    assert.equal(controller.storedNode, null);

    controller.captureScrollSnapshot = () => ({
      context,
      surfaces: [{ id: "task-list" }],
    });
    assert.equal(controller.startScroll(), true);
    assert.equal(controller.storedNode, KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE);
    controller.applyTransition(KEYBOARD_NAVIGATION_EVENT.SCROLL_CANCELLED);

    controller.captureScrollSnapshot = () => ({
      context,
      surfaces: [{ id: "task-list" }, { id: "conversation" }],
    });
    assert.equal(controller.startScroll(), true);
    assert.equal(
      controller.storedNode,
      KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING,
    );
    controller.applyTransition(
      KEYBOARD_NAVIGATION_EVENT.SCROLL_SELECTION_CANCELLED,
    );

    const modal = { kind: "modal", blocked: false };
    controller.resolveInteractionContext = () => modal;
    controller.captureScrollSnapshot = () => ({
      context: modal,
      surfaces: [{ id: "one" }, { id: "two" }],
    });
    assert.equal(controller.startScroll(), true);
    assert.equal(
      controller.storedNode,
      KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING,
    );
    controller.applyTransition(
      KEYBOARD_NAVIGATION_EVENT.SCROLL_SELECTION_CANCELLED,
    );

    const popover = { kind: "popover", blocked: false };
    controller.resolveInteractionContext = () => popover;
    controller.captureScrollSnapshot = () => ({
      context: popover,
      surfaces: [{ id: "one" }, { id: "two" }],
    });
    assert.equal(controller.startScroll(), false);
    assert.equal(controller.storedNode, null);
  } finally {
    restoreDom();
  }
});

test("active repeated commands move only the bound scrollport and consume boundaries", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const scrollport = {
      top: 50,
      get scrollTop() { return this.top; },
      set scrollTop(value) { this.top = Math.min(400, Math.max(0, value)); },
      scrollHeight: 500,
      clientHeight: 100,
      left: 50,
      get scrollLeft() { return this.left; },
      set scrollLeft(value) { this.left = Math.min(400, Math.max(0, value)); },
      scrollWidth: 500,
      clientWidth: 100,
    };
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
    controller.activeSession = {
      scrollport,
      availableAxes: ["vertical", "horizontal"],
    };
    controller.activeBindingIsCurrent = () => true;

    const repeated = keyEvent("j", { code: "KeyJ", repeat: true });
    controller.handleActiveKeydown(repeated);
    assert.equal(scrollport.scrollTop, 60);
    assert.equal(repeated.prevented, true);
    assert.equal(repeated.stopped, true);

    scrollport.scrollTop = 400;
    const boundary = keyEvent("D", { code: "KeyD", repeat: true });
    controller.handleActiveKeydown(boundary);
    assert.equal(scrollport.scrollTop, 400);
    assert.equal(boundary.prevented, true);

    const horizontal = keyEvent("l", { code: "KeyL", repeat: true });
    controller.handleActiveKeydown(horizontal);
    assert.equal(scrollport.scrollLeft, 60);
    assert.equal(horizontal.prevented, true);
    scrollport.scrollLeft = 400;
    const horizontalBoundary = keyEvent("L", {
      code: "KeyL",
      repeat: true,
    });
    controller.handleActiveKeydown(horizontalBoundary);
    assert.equal(scrollport.scrollLeft, 400);
    assert.equal(horizontalBoundary.prevented, true);

    const modified = keyEvent("j", { code: "KeyJ", ctrlKey: true });
    controller.handleActiveKeydown(modified);
    assert.equal(scrollport.scrollTop, 400);
    assert.equal(modified.prevented, false);
  } finally {
    restoreDom();
  }
});

test("capture intersects declared axes with exact current overflow", () => {
  const restoreDom = installEventGlobals();
  try {
    document.documentElement = { clientWidth: 800, clientHeight: 600 };
    const controller = createController();
    const scrollport = element({
      isConnected: true,
      clientHeight: 100,
      scrollHeight: 101,
      clientWidth: 100,
      scrollWidth: 260,
      getBoundingClientRect: () => rect(20, 20, 220, 120),
    });
    const root = element({
      isConnected: true,
      contains: (candidate) => candidate === scrollport,
      getBoundingClientRect: () => rect(0, 0, 500, 500),
    });
    const context = {
      id: "workspace",
      kind: "workspace",
      root,
      presentation: presentationOf({ hud: element(), selector: scrollSelector() }),
      scroll: {
        blocked: false,
        surfaces: [{
          id: "code",
          label: "Code",
          scrollport,
          axes: ["vertical", "horizontal"],
          clipRoots: [],
        }],
        mutationRoots: [],
        resizeElements: [],
        scrollRoots: [scrollport],
      },
    };

    let snapshot = controller.captureScrollSnapshot(context);
    assert.equal(snapshot.surfaces.length, 1);
    assert.deepEqual(snapshot.surfaces[0].axes, [
      "vertical",
      "horizontal",
    ]);
    assert.deepEqual(snapshot.surfaces[0].availableAxes, ["horizontal"]);

    scrollport.scrollHeight = 260;
    snapshot = controller.captureScrollSnapshot(context);
    assert.equal(snapshot.surfaces.length, 1);
    assert.deepEqual(snapshot.surfaces[0].availableAxes, [
      "vertical",
      "horizontal",
    ]);

    scrollport.scrollWidth = 101;
    scrollport.scrollHeight = 101;
    assert.equal(controller.captureScrollSnapshot(context).surfaces.length, 0);
  } finally {
    restoreDom();
  }
});

test("active S releases Scroll and selects from fresh surfaces including the current one", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const order = [];
    const context = { kind: "workspace", blocked: false };
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
    controller.activeSession = {
      id: "conversation",
      cleanup: [() => order.push("detach-scroll")],
      context: { hud: { close: () => order.push("hud-close") } },
    };
    controller.activeBindingIsCurrent = () => true;
    controller.resolveInteractionContext = () => context;
    controller.captureScrollSnapshot = () => ({
      context,
      surfaces: [{ id: "conversation" }, { id: "newly-visible-code" }],
    });
    controller.beginSelection = (snapshot) => {
      assert.equal(controller.activeSession, null);
      assert.equal(controller.storedNode, KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING);
      assert.deepEqual(snapshot.surfaces.map(({ id }) => id), [
        "conversation", "newly-visible-code",
      ]);
      order.push("select");
      return true;
    };

    const event = keyEvent("s", { code: "KeyS" });
    controller.handleKeydown(event);

    assert.deepEqual(order, ["detach-scroll", "hud-close", "select"]);
    assert.equal(controller.workspace.dataset.scrollModeLastExit, "scroll-reselect");
    assert.equal(event.prevented, true);
    assert.equal(event.stopped, true);
  } finally {
    restoreDom();
  }
});

test("active S retains a sole surface and does not escape a popover or blocked context", () => {
  const restoreDom = installEventGlobals();
  try {
    for (const context of [
      { kind: "workspace", blocked: false },
      { kind: "modal", blocked: false },
      { kind: "popover", blocked: false },
      { kind: "workspace", blocked: true },
    ]) {
      const controller = createController();
      const session = { id: "current", context };
      controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
      controller.activeSession = session;
      controller.activeBindingIsCurrent = () => true;
      controller.resolveInteractionContext = () => context;
      controller.captureScrollSnapshot = () => ({
        context,
        surfaces: [{ id: "current" }],
      });

      const event = keyEvent("s", { code: "KeyS" });
      controller.handleKeydown(event);
      assert.equal(controller.activeSession, session);
      assert.equal(controller.storedNode, KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE);
      assert.equal(event.prevented, true);

      if (context.kind === "popover" || context.blocked) {
        controller.captureScrollSnapshot = () => ({
          context,
          surfaces: [{ id: "current" }, { id: "other" }],
        });
        controller.handleKeydown(keyEvent("s", { code: "KeyS" }));
        assert.equal(controller.activeSession, session);
      }
    }
  } finally {
    restoreDom();
  }
});

test("active S normalizes letter and physical keys while rejecting repeats, modifiers, and composition", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
    let reselected = 0;
    controller.reselectScroll = () => reselected += 1;

    for (const options of [
      { repeat: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true },
      { isComposing: true },
    ]) {
      const event = Object.assign(keyEvent("s", { code: "KeyS" }), options);
      controller.handleKeydown(event);
      assert.equal(event.prevented, false);
    }

    controller.compositionActive = true;
    controller.handleKeydown(keyEvent("s", { code: "KeyS" }));
    assert.equal(reselected, 0);
    controller.compositionActive = false;

    for (const key of ["s", "S", "ㄴ"]) {
      const event = keyEvent(key, { code: "KeyS" });
      controller.handleKeydown(event);
      assert.equal(event.prevented, true);
    }
    assert.equal(reselected, 3);
  } finally {
    restoreDom();
  }
});

test("active S cancels a stale binding instead of selecting in a different context", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
    controller.activeSession = {
      cleanup: [],
      context: { hud: { close() {} } },
    };
    controller.activeBindingIsCurrent = () => false;

    controller.handleKeydown(keyEvent("s", { code: "KeyS" }));
    assert.equal(controller.activeSession, null);
    assert.equal(controller.storedNode, null);
    assert.equal(controller.workspace.dataset.scrollModeLastExit, "binding-invalidated");
  } finally {
    restoreDom();
  }
});

test("active F closes Scroll before collecting a fresh Action Hint session", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const order = [];
    const snapshot = { targets: [{ id: "settings" }] };
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
    controller.activeSession = {
      cleanup: [() => order.push("detach-scroll")],
      context: { hud: { close: () => order.push("hud-close") } },
    };
    controller.actionHints.prepareSnapshot = () => {
      assert.equal(controller.storedNode, null);
      assert.equal(controller.activeSession, null);
      order.push("capture-hints");
      return snapshot;
    };
    controller.actionHints.startSession = (candidate) => {
      assert.equal(candidate, snapshot);
      order.push("start-hints");
      return true;
    };

    const repeated = keyEvent("f", { code: "KeyF", repeat: true });
    controller.handleKeydown(repeated);
    assert.equal(controller.storedNode, KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE);
    assert.equal(repeated.prevented, false);

    const event = keyEvent("f", { code: "KeyF" });
    controller.handleKeydown(event);

    assert.deepEqual(order, [
      "detach-scroll",
      "hud-close",
      "capture-hints",
      "start-hints",
    ]);
    assert.equal(controller.storedNode, KEYBOARD_NAVIGATION_NODE.HINT);
    assert.equal(
      controller.workspace.dataset.scrollModeLastExit,
      "action-hints",
    );
    assert.equal(event.prevented, true);
    assert.equal(event.stopped, true);
  } finally {
    restoreDom();
  }
});

test("active F leaves no stored mode when the fresh context has no Hint target", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
    controller.activeSession = {
      cleanup: [],
      context: { hud: { close() {} } },
    };
    controller.actionHints.prepareSnapshot = () => null;

    const active = keyEvent("f", { code: "KeyF" });
    controller.handleKeydown(active);
    assert.equal(controller.storedNode, null);
    assert.equal(controller.activeSession, null);
    assert.equal(active.prevented, true);
    assert.equal(active.stopped, true);
  } finally {
    restoreDom();
  }
});

test("Scroll selection keeps matching prefixes and exits on unmatched printable input", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const selector = scrollSelector();
    let progression = null;
    let closeCalls = 0;
    selector.updateInput = (next) => {
      progression = next;
    };
    selector.close = () => {
      closeCalls += 1;
    };
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING;
    controller.selectionSession = {
      selector,
      surfaces: [{ code: "FA" }],
      buffer: "",
      cleanup: [],
    };

    const prefix = keyEvent("f", { code: "KeyF" });
    controller.handleKeydown(prefix);
    assert.deepEqual(progression, {
      buffer: "F",
      matches: ["FA"],
      exact: "",
      status: "partial",
    });
    assert.equal(
      controller.storedNode,
      KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING,
    );
    assert.equal(prefix.prevented, true);
    assert.equal(prefix.stopped, true);

    const unmatchedLetter = keyEvent("z", { code: "KeyZ" });
    controller.handleKeydown(unmatchedLetter);
    assert.equal(controller.storedNode, null);
    assert.equal(controller.selectionSession, null);
    assert.equal(controller.workspace.dataset.scrollModeLastExit, "no-match");
    assert.equal(closeCalls, 1);
    assert.equal(unmatchedLetter.prevented, true);
    assert.equal(unmatchedLetter.stopped, true);

    const unsupported = createController();
    unsupported.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING;
    unsupported.selectionSession = {
      selector: scrollSelector(),
      surfaces: [{ code: "A" }],
      buffer: "",
      cleanup: [],
    };
    const number = keyEvent("1");
    unsupported.handleKeydown(number);
    assert.equal(unsupported.storedNode, null);
    assert.equal(unsupported.selectionSession, null);
    assert.equal(
      unsupported.workspace.dataset.scrollModeLastExit,
      "no-match",
    );
    assert.equal(number.prevented, true);
    assert.equal(number.stopped, true);
  } finally {
    restoreDom();
  }
});

test("Scroll selection accepts events only from its pinned context selector", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const selector = scrollSelector();
    const selected = [];
    controller.selectionSession = { selector };
    controller.selectSurface = (code) => selected.push(code);

    const foreign = {
      target: scrollSelector(),
      detail: { code: "A" },
      stopPropagation() {
        throw new Error("foreign selector event must not be consumed");
      },
    };
    controller.boundSurfaceSelect(foreign);
    assert.deepEqual(selected, []);

    let stopped = false;
    controller.boundSurfaceSelect({
      target: selector,
      detail: { code: "S" },
      stopPropagation: () => {
        stopped = true;
      },
    });
    assert.deepEqual(selected, ["S"]);
    assert.equal(stopped, true);
  } finally {
    restoreDom();
  }
});

test("continues Action Hints into an owner that declares itself session-bound", () => {
  const restoreDom = installEventGlobals();
  try {
    const { controller, order, hooks, activate } = continuationController();
    const workspace = hintContext("workspace", "workspace");
    const popover = hintContext("popover:model", "popover", {
      sessionBound: true,
    });
    controller.collectKeyboardNavigationContexts = () => [workspace, popover];

    document.popover = popover.root;
    controller.actionHints.afterActivation(
      { id: "model", actionId: "task.model.choose", code: "M" },
      { context: workspace },
    );
    assert.equal(hooks(), 1);
    assert.deepEqual(order, [], "the popover is read once it has drawn");

    nextFrame();
    assert.deepEqual(order, ["capture", "start"]);
    assert.equal(controller.storedNode, KEYBOARD_NAVIGATION_NODE.HINT);
  } finally {
    restoreDom();
  }
});

test("continues into a declared popover inside the open product modal", () => {
  const restoreDom = installEventGlobals();
  try {
    const { controller, order, activate } = continuationController();
    const modal = hintContext("fork", "modal");
    const popover = hintContext("fork:model", "popover", {
      sessionBound: true,
    });
    const modalContains = modal.root.contains;
    modal.root.contains = (candidate) =>
      modalContains(candidate) || candidate === popover.root;
    controller.collectKeyboardNavigationContexts = () => [modal, popover];

    document.modal = modal.root;
    document.popover = popover.root;
    activate(modal);

    assert.deepEqual(order, ["capture", "start"]);
    assert.equal(controller.storedNode, KEYBOARD_NAVIGATION_NODE.HINT);
  } finally {
    restoreDom();
  }
});

test("leaves Action Hints closed unless a different session-bound owner appears", () => {
  const restoreDom = installEventGlobals();
  try {
    const { controller, order, hooks, activate } = continuationController();
    const workspace = hintContext("workspace", "workspace");
    const manual = hintContext("popover:details", "popover");
    const automatic = hintContext("popover:model", "popover", {
      sessionBound: true,
    });
    controller.collectKeyboardNavigationContexts = () => [
      workspace,
      manual,
      automatic,
    ];

    document.popover = manual.root;
    activate(workspace);
    assert.deepEqual(order, []);
    assert.equal(controller.storedNode, null);

    document.popover = automatic.root;
    activate(automatic);
    assert.deepEqual(order, []);
    assert.equal(controller.storedNode, null);

    document.popover = null;
    activate(automatic);
    assert.deepEqual(order, []);
    assert.equal(controller.storedNode, null);

    document.popover = automatic.root;
    document.activeElement = element({
      matches: (selector) => selector.includes("input:not"),
    });
    activate(workspace);
    assert.deepEqual(order, []);
    assert.equal(controller.storedNode, null);
    document.activeElement = null;

    controller.actionHints.prepareSnapshot = () => {
      order.push("capture");
      return null;
    };
    activate(workspace);
    assert.deepEqual(order, ["capture"]);
    assert.equal(controller.storedNode, null);
    assert.equal(hooks(), 5);
  } finally {
    restoreDom();
  }
});

test("where the same context stays, only the target decides whether hints continue", () => {
  const restoreDom = installEventGlobals();
  try {
    for (const context of [
      hintContext("workspace", "workspace"),
      hintContext("dialog", "modal"),
      hintContext("switcher", "modal", { sessionBound: true }),
    ]) {
      const { controller, order } = continuationController();
      controller.collectKeyboardNavigationContexts = () => [context];
      document.modal = context.kind === "modal" ? context.root : null;
      const activate = (fields) => {
        controller.actionHints.afterActivation(
          { id: "target", actionId: "button.activate", code: "S", ...fields },
          { context },
        );
        nextFrame();
      };

      activate({});
      assert.deepEqual(order, [], context.id);

      activate({ continuesSession: true });
      assert.deepEqual(order, ["capture", "start"], context.id);
      assert.equal(controller.storedNode, KEYBOARD_NAVIGATION_NODE.HINT);
    }
  } finally {
    restoreDom();
  }
});

test("where another context takes over, only that context decides whether hints continue", () => {
  const restoreDom = installEventGlobals();
  try {
    const { controller, order } = continuationController();
    const workspace = hintContext("workspace", "workspace");
    const switcher = hintContext("switcher", "modal", { sessionBound: true });
    controller.collectKeyboardNavigationContexts = () => [workspace, switcher];
    const activate = (context, continuesSession) => {
      controller.actionHints.afterActivation(
        {
          id: "target",
          actionId: "button.activate",
          code: "S",
          continuesSession,
        },
        { context },
      );
      nextFrame();
    };

    document.modal = null;
    activate(switcher, true);
    assert.deepEqual(order, []);

    document.modal = switcher.root;
    activate(workspace, false);
    assert.deepEqual(order, ["capture", "start"]);
  } finally {
    restoreDom();
  }
});

test("a user dismissal inside a session-bound context is reported to its owner", () => {
  const restoreDom = installEventGlobals();
  try {
    const { controller, activate } = continuationController();
    const workspace = hintContext("workspace", "workspace");
    const popover = hintContext("popover:model", "popover", {
      sessionBound: true,
    });
    const dispatched = [];
    popover.root.dispatchEvent = (event) => {
      dispatched.push(`${event.type}:${event.bubbles}`);
      return true;
    };
    workspace.root.dispatchEvent = () => {
      dispatched.push("workspace");
      return true;
    };
    controller.collectKeyboardNavigationContexts = () => [workspace, popover];
    document.popover = popover.root;
    const exit = (detail) => controller.actionHints.onSessionExit(detail);

    for (const reason of ["escape", "no-match", "overlay"]) {
      activate(workspace);
      assert.equal(controller.storedNode, KEYBOARD_NAVIGATION_NODE.HINT);
      exit({ activated: false, reason, context: popover });
      assert.equal(controller.storedNode, null);
    }
    controller.startActionHints();
    assert.equal(controller.storedNode, KEYBOARD_NAVIGATION_NODE.HINT);
    exit({ activated: false, reason: "escape", context: popover });
    assert.deepEqual(
      dispatched,
      Array(4).fill("caffold:keyboard-session-dismiss:true"),
    );

    activate(workspace);
    exit({ activated: false, reason: "snapshot-invalidated", context: popover });
    activate(workspace);
    exit({ activated: false, reason: "scroll", context: popover });
    activate(workspace);
    exit({ activated: true, target: {}, context: popover });
    document.popover = null;
    controller.startActionHints();
    exit({ activated: false, reason: "escape", context: workspace });
    assert.equal(dispatched.length, 4);
  } finally {
    restoreDom();
  }
});

test("a session-bound binding reserves S and a bare S switches Hint to Scroll", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const workspace = hintContext("workspace", "workspace");
    const popover = hintContext("popover:model", "popover", {
      sessionBound: true,
    });
    controller.collectKeyboardNavigationContexts = () => [workspace, popover];
    assert.deepEqual(controller.resolveActionHintBinding().reservedCodes, []);
    document.popover = popover.root;
    assert.deepEqual(controller.resolveActionHintBinding().reservedCodes, ["S"]);

    const order = [];
    controller.actionHints.handleHintKeydown = () => order.push("code");
    controller.actionHints.cancel = (reason) => {
      order.push(`cancel:${reason}`);
      return true;
    };
    controller.startScroll = () => {
      order.push("scroll");
      return true;
    };
    controller.captureScrollSnapshot = () => ({
      context: { blocked: false },
      surfaces: [{}],
    });
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.HINT;
    controller.actionHints.session = {
      binding: { reservedCodes: ["S"] },
      buffer: "",
    };

    const bare = keyEvent("s", { code: "KeyS" });
    controller.handleKeydown(bare);
    assert.deepEqual(order, ["cancel:scroll", "scroll"]);
    assert.equal(bare.prevented, true);

    controller.actionHints.session.buffer = "A";
    controller.handleKeydown(keyEvent("s", { code: "KeyS" }));
    assert.deepEqual(order, ["cancel:scroll", "scroll", "code"]);

    controller.actionHints.session.buffer = "";
    controller.captureScrollSnapshot = () => ({
      context: { blocked: false },
      surfaces: [],
    });
    const idle = keyEvent("s", { code: "KeyS" });
    controller.handleKeydown(idle);
    assert.deepEqual(order, ["cancel:scroll", "scroll", "code"]);
    assert.equal(idle.prevented, true);
    assert.equal(controller.storedNode, KEYBOARD_NAVIGATION_NODE.HINT);

    controller.actionHints.session.binding.reservedCodes = [];
    controller.handleKeydown(keyEvent("s", { code: "KeyS" }));
    assert.deepEqual(order, ["cancel:scroll", "scroll", "code", "code"]);
  } finally {
    restoreDom();
  }
});

test("Escape in a session-bound active Scroll reports a dismissal and switching does not", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const dispatched = [];
    const root = element();
    root.dispatchEvent = (event) => {
      dispatched.push(event.type);
      return true;
    };
    const activeSession = (sessionBound) => ({
      cleanup: [],
      context: { root, sessionBound, hud: { close() {} } },
    });

    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
    controller.activeSession = activeSession(true);
    assert.equal(controller.cancelActive("action-hints"), true);
    assert.deepEqual(dispatched, []);

    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
    controller.activeSession = activeSession(true);
    assert.equal(controller.cancelActive("escape"), true);
    assert.deepEqual(dispatched, ["caffold:keyboard-session-dismiss"]);

    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
    controller.activeSession = activeSession(false);
    assert.equal(controller.cancelActive("escape"), true);
    assert.deepEqual(dispatched, ["caffold:keyboard-session-dismiss"]);
  } finally {
    restoreDom();
  }
});

test("resolves workspace, exact modal, and registered popover ownership", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const workspace = context("workspace", "workspace");
    const modal = context("current-plan", "modal");
    const popover = context("popover:model", "popover");
    controller.collectKeyboardNavigationContexts = () => [
      workspace,
      modal,
      popover,
    ];

    assert.equal(controller.resolveInteractionContext()?.root, workspace.root);
    document.modal = modal.root;
    assert.equal(controller.resolveInteractionContext()?.root, modal.root);
    document.modals = [modal.root, element()];
    assert.equal(controller.resolveInteractionContext(), null);
    assert.equal(controller.hasUnregisteredInteractionOwner(), true);
    document.modals = null;
    document.modal = element();
    assert.equal(controller.resolveInteractionContext(), null);
    document.modal = null;
    document.popover = popover.root;
    assert.equal(controller.resolveInteractionContext()?.root, popover.root);

    document.modal = element({ contains: (candidate) => candidate === popover.root });
    assert.equal(controller.resolveInteractionContext()?.root, popover.root);
    document.modal = element({ contains: () => false });
    assert.equal(controller.resolveInteractionContext(), null);

    document.modal = null;
    document.popover = element();
    assert.equal(controller.resolveInteractionContext(), null);
    document.popovers = [popover.root, element()];
    assert.equal(controller.resolveInteractionContext(), null);
  } finally {
    restoreDom();
  }
});

test("a detail can cover its own list without admitting competing dialogs", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const list = context("history", "modal");
    const detail = context("schedule", "modal");
    controller.collectKeyboardNavigationContexts = () => [detail];

    document.modals = [list.root, detail.root];
    assert.equal(controller.resolveInteractionContext(), null);

    detail.coveredModals = [list.root];
    assert.equal(controller.resolveInteractionContext()?.root, detail.root);

    document.modals = [detail.root, list.root];
    assert.equal(controller.resolveInteractionContext()?.root, detail.root);
    assert.equal(controller.hasUnregisteredInteractionOwner(), false);

    const popup = context("actions", "popover");
    controller.collectKeyboardNavigationContexts = () => [detail, popup];
    document.popover = popup.root;
    assert.equal(controller.resolveInteractionContext(), null);

    const contains = detail.root.contains;
    detail.root.contains = (node) => node === popup.root || contains.call(detail.root, node);
    assert.equal(controller.resolveInteractionContext()?.root, popup.root);
    document.popover = null;

    controller.collectKeyboardNavigationContexts = () => [detail];
    document.modals = [detail.root, element()];
    assert.equal(controller.resolveInteractionContext(), null);

    document.modals = [list.root, detail.root, element()];
    assert.equal(controller.resolveInteractionContext(), null);

    document.modals = [list.root, detail.root];
    controller.collectKeyboardNavigationContexts = () => [list, detail];
    assert.equal(controller.resolveInteractionContext(), null);

    document.modals = [list.root];
    assert.equal(controller.resolveInteractionContext()?.root, list.root);
  } finally {
    restoreDom();
  }
});

test("shortcut help owns the keyboard over the dialogs it covers", () => {
  const restoreDom = installEventGlobals();
  try {
    const covered = context("conversation-switcher", "modal");
    const help = context("app:keyboard-shortcuts", "modal");
    const dialog = keyboardShortcutDialog({
      onOpen: () => {
        document.modals = [covered.root, help.root];
      },
    });
    const controller = createController({ shortcutDialog: dialog });
    controller.collectKeyboardNavigationContexts = () => [covered, help];
    document.modal = covered.root;
    assert.equal(controller.resolveInteractionContext()?.root, covered.root);

    assert.equal(controller.startShortcutHelp(), true);
    assert.equal(controller.resolveInteractionContext()?.root, help.root);
    assert.equal(controller.hasUnregisteredInteractionOwner(), false);

    // A dialog that opens over the help competes with it.
    document.modals = [covered.root, help.root, element()];
    assert.equal(controller.resolveInteractionContext(), null);

    document.modals = [covered.root, help.root];
    controller.closeShortcutHelp("test", { restoreFocus: false });
    document.modals = null;
    assert.equal(controller.resolveInteractionContext()?.root, covered.root);
  } finally {
    restoreDom();
  }
});

test("registered modal consumes only the first non-composing Editing Escape", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const root = element();
    const input = element({
      isConnected: true,
      matches: (selector) => selector.includes("input:not"),
      closest: () => null,
    });
    const cancel = element({
      isConnected: true,
      hidden: false,
      disabled: false,
      focus(options) {
        assert.deepEqual(options, { preventScroll: true });
        document.activeElement = cancel;
      },
    });
    const presentation = presentationOf();
    root.contains = (candidate) =>
      [root, input, cancel, presentation].includes(candidate);
    controller.collectKeyboardNavigationContexts = () => [{
      id: "fork",
      kind: "modal",
      root,
      presentation,
      sessionBound: false,
      actionHints: null,
      scroll: null,
      editing: { escapeTarget: (editable) => editable === input ? cancel : null },
    }];
    document.modal = root;
    document.activeElement = input;

    const first = keyEvent("Escape");
    first.target = input;
    controller.handleKeydown(first);
    assert.equal(first.prevented, true);
    assert.equal(first.stopped, true);
    assert.equal(document.activeElement, cancel);

    const second = keyEvent("Escape");
    second.target = cancel;
    controller.handleKeydown(second);
    assert.equal(second.prevented, false);
    assert.equal(second.stopped, false);
  } finally {
    restoreDom();
  }
});

test("Editing Escape stays native for composition, unknown modal, or invalid target", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const root = element();
    const input = element({
      isConnected: true,
      matches: (selector) => selector.includes("input:not"),
      closest: () => null,
    });
    root.contains = (candidate) => candidate === root || candidate === input;
    document.activeElement = input;
    document.modal = root;

    const unknown = keyEvent("Escape");
    unknown.target = input;
    controller.handleKeydown(unknown);
    assert.equal(unknown.prevented, false);

    controller.collectKeyboardNavigationContexts = () => [{
      id: "modal",
      kind: "modal",
      root,
      editing: { escapeTarget: () => element({ isConnected: true }) },
    }];
    const invalid = keyEvent("Escape");
    invalid.target = input;
    controller.handleKeydown(invalid);
    assert.equal(invalid.prevented, false);

    const composing = keyEvent("Escape");
    composing.target = input;
    composing.isComposing = true;
    controller.handleKeydown(composing);
    assert.equal(composing.prevented, false);
  } finally {
    restoreDom();
  }
});

test("rejects malformed and duplicate provider identities centrally", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const root = element();
    const hud = element({ show() {}, close() {}, updateLabel() {} });
    const selector = scrollSelector();
    const scrollport = element();
    const surface = {
      id: "same",
      label: "Surface",
      scrollport,
      axes: ["vertical"],
      availableAxes: ["vertical"],
      clipRoots: [],
    };
    root.contains = (candidate) =>
      candidate === root || candidate === hud || candidate === selector;
    controller.collectKeyboardNavigationContexts = () => [{
      id: "workspace",
      kind: "workspace",
      root,
      presentation: presentationOf({ hud: hud, selector: selector }),
      scroll: {
        blocked: false,
        surfaces: [surface, { ...surface }],
        mutationRoots: [],
        resizeElements: [],
        scrollRoots: [],
      },
    }];
    assert.equal(controller.safeCollectKeyboardNavigationContexts(), null);

    controller.collectKeyboardNavigationContexts = () => [
      context("duplicate", "workspace"),
      context("duplicate", "modal"),
    ];
    assert.equal(controller.safeCollectKeyboardNavigationContexts(), null);
  } finally {
    restoreDom();
  }
});

test("settings, route, and composition ownership clean an active Scroll session", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const exits = [];
    const beginActive = () => {
      controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
      controller.activeSession = {
        cleanup: [],
        context: { hud: { close: () => exits.push("hud-close") } },
      };
    };

    beginActive();
    controller.boundSettingsChange({
      detail: { settings: { actionHintsEnabled: false } },
    });
    assert.equal(controller.storedNode, null);
    assert.deepEqual(exits, ["hud-close"]);

    beginActive();
    controller.routeWillChange();
    assert.equal(controller.storedNode, null);
    assert.deepEqual(exits, ["hud-close", "hud-close"]);

    beginActive();
    controller.boundCompositionStart({ target: element() });
    assert.equal(controller.storedNode, null);
    assert.equal(controller.compositionActive, true);
    assert.deepEqual(exits, ["hud-close", "hud-close", "hud-close"]);
  } finally {
    restoreDom();
  }
});

test("observer revalidation ignores initial stable delivery and cancels real drift", async () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const selection = { revalidationQueued: false };
    controller.selectionSession = selection;
    controller.selectionSnapshotIsCurrent = () => true;
    controller.queueSelectionRevalidation(selection);
    await Promise.resolve();
    assert.equal(controller.selectionSession, selection);

    controller.selectionSnapshotIsCurrent = () => false;
    controller.cancelSelection = () => {
      controller.selectionSession = null;
      return true;
    };
    controller.queueSelectionRevalidation(selection);
    await Promise.resolve();
    assert.equal(controller.selectionSession, null);

    const active = { revalidationQueued: false };
    controller.activeSession = active;
    controller.activeBindingIsCurrent = () => true;
    controller.queueActiveRevalidation(active);
    await Promise.resolve();
    assert.equal(controller.activeSession, active);

    controller.activeBindingIsCurrent = () => false;
    controller.cancelActive = () => {
      controller.activeSession = null;
      return true;
    };
    controller.queueActiveRevalidation(active);
    await Promise.resolve();
    assert.equal(controller.activeSession, null);
  } finally {
    restoreDom();
  }
});

test("Scroll selection ignores stale scroll delivery and cancels real movement", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const scrollRoot = Object.assign(new FakeEventTarget(), {
      scrollLeft: 0,
      scrollTop: 40,
    });
    const selection = {
      cleanup: [],
      selector: scrollSelector(),
      context: {
        mutationRoots: [],
        resizeElements: [],
        scrollRoots: [scrollRoot],
      },
      mutationObserver: null,
      opener: null,
      ownershipObserver: null,
      resizeObserver: null,
    };
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING;
    controller.selectionSession = selection;
    controller.attachSelectionSignals(selection);
    const listener = [...scrollRoot.listeners.get("scroll")][0];

    listener();
    assert.equal(controller.selectionSession, selection);

    scrollRoot.scrollTop = 50;
    listener();
    assert.equal(controller.selectionSession, null);
    assert.equal(controller.workspace.dataset.scrollModeLastExit, "scroll");
  } finally {
    restoreDom();
  }
});

test("active Scroll ignores its own movement and revalidates ancestor or sibling movement", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const selected = Object.assign(new FakeEventTarget(), {
      scrollLeft: 0,
      scrollTop: 0,
    });
    const ancestor = Object.assign(new FakeEventTarget(), {
      scrollLeft: 0,
      scrollTop: 40,
    });
    const sibling = Object.assign(new FakeEventTarget(), {
      scrollLeft: 12,
      scrollTop: 0,
    });
    const session = {
      cleanup: [],
      context: { kind: "workspace", root: element(), hud: { close() {} } },
      mutationRoots: [],
      resizeElements: [],
      scrollRoots: [selected, ancestor, sibling],
      scrollport: selected,
    };
    const queued = [];
    controller.activeSession = session;
    controller.activeBindingIsCurrent = () => true;
    controller.queueActiveRevalidation = (candidate) => queued.push(candidate);
    controller.attachActiveSignals(session);

    assert.equal(selected.listenerCount("scroll"), 0);
    assert.equal(ancestor.listenerCount("scroll"), 1);
    assert.equal(sibling.listenerCount("scroll"), 1);

    selected.scrollLeft = 20;
    assert.deepEqual(queued, []);
    const ancestorListener = [...ancestor.listeners.get("scroll")][0];
    ancestorListener();
    assert.deepEqual(queued, []);
    ancestor.scrollTop = 60;
    ancestorListener();
    assert.deepEqual(queued, [session]);
    const siblingListener = [...sibling.listeners.get("scroll")][0];
    sibling.scrollLeft = 20;
    siblingListener();
    assert.deepEqual(queued, [session, session]);
  } finally {
    restoreDom();
  }
});

test("viewport signals ignore stale delivery and cancel real snapshot drift", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const selection = {
      cleanup: [],
      selector: scrollSelector(),
      context: {
        mutationRoots: [],
        resizeElements: [],
        scrollRoots: [],
      },
      mutationObserver: null,
      opener: null,
      ownershipObserver: null,
      resizeObserver: null,
    };
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING;
    controller.selectionSession = selection;
    controller.selectionSnapshotIsCurrent = () => true;
    controller.attachSelectionSignals(selection);
    const selectionResize = [...window.listeners.get("resize")][0];

    selectionResize();
    assert.equal(controller.selectionSession, selection);

    controller.selectionSnapshotIsCurrent = () => false;
    selectionResize();
    assert.equal(controller.selectionSession, null);
    assert.equal(controller.workspace.dataset.scrollModeLastExit, "viewport");

    const active = {
      cleanup: [],
      context: { kind: "workspace", hud: { close() {} }, root: element() },
      mutationRoots: [],
      ownershipObserver: null,
      resizeElements: [],
      scrollRoots: [],
      resizeObserver: null,
    };
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
    controller.activeSession = active;
    controller.activeBindingIsCurrent = () => true;
    controller.attachActiveSignals(active);
    const activeResize = [...window.listeners.get("resize")][0];

    activeResize();
    assert.equal(controller.activeSession, active);

    controller.activeBindingIsCurrent = () => false;
    activeResize();
    assert.equal(controller.activeSession, null);
    assert.equal(controller.workspace.dataset.scrollModeLastExit, "viewport");
  } finally {
    restoreDom();
  }
});

test("opening beforetoggle invalidates selection and active mode before selector state changes", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const selection = {
      cleanup: [],
      selector: scrollSelector(),
      context: { mutationRoots: [], resizeElements: [], scrollRoots: [] },
      mutationObserver: null,
      opener: null,
      ownershipObserver: null,
      resizeObserver: null,
    };
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_SELECTING;
    controller.selectionSession = selection;
    controller.hasUnregisteredInteractionOwner = () => false;
    controller.attachSelectionSignals(selection);
    dispatchBeforeToggleOpen();
    assert.equal(controller.selectionSession, null);
    assert.equal(
      controller.workspace.dataset.scrollModeLastExit,
      "interaction-owner",
    );

    const active = {
      cleanup: [],
      context: { kind: "workspace", hud: { close() {} }, root: element() },
      mutationRoots: [],
      ownershipObserver: null,
      resizeElements: [],
      scrollRoots: [],
      resizeObserver: null,
    };
    controller.storedNode = KEYBOARD_NAVIGATION_NODE.SCROLL_ACTIVE;
    controller.activeSession = active;
    controller.activeBindingIsCurrent = () => true;
    controller.attachActiveSignals(active);
    dispatchBeforeToggleOpen();
    assert.equal(controller.activeSession, null);
    assert.equal(
      controller.workspace.dataset.scrollModeLastExit,
      "interaction-owner",
    );
  } finally {
    restoreDom();
  }
});

test("active revalidation keeps one binding and refreshes its retained presentation", () => {
  const restoreDom = installEventGlobals();
  try {
    const controller = createController();
    const root = element();
    const hud = element({ show() {}, close() {}, updateLabel() {} });
    const scrollport = element();
    const clipRoot = element();
    const viewport = {
      rect: rect(0, 0, 100, 100),
      scale: 1,
      devicePixelRatio: 2,
    };
    const context = {
      id: "workspace",
      kind: "workspace",
      root,
      hud,
    };
    const session = {
      id: "conversation",
      label: "Before",
      scrollport,
      axes: ["vertical"],
      availableAxes: ["vertical"],
      clipRoots: [clipRoot],
      visibleRect: rect(0, 0, 80, 80),
      context,
      contextRect: rect(0, 0, 100, 100),
      viewport,
    };
    const refreshed = [];
    controller.hasUnregisteredInteractionOwner = () => false;
    controller.resolveInteractionContext = () => context;
    controller.captureScrollSnapshot = () => ({
      context,
      contextRect: rect(0, 0, 90, 100),
      viewport,
      surfaces: [{
        id: "conversation",
        label: "After",
        scrollport,
        axes: ["vertical"],
        availableAxes: ["vertical"],
        clipRoots: [clipRoot],
        visibleRect: rect(0, 0, 70, 80),
      }],
    });
    controller.showActiveHud = (current) => {
      refreshed.push({
        label: current.label,
        visibleRect: current.visibleRect,
        contextRect: current.contextRect,
      });
      return true;
    };

    assert.equal(controller.activeBindingIsCurrent(session, {
      refreshPresentation: true,
    }), true);
    assert.deepEqual(refreshed, [{
      label: "After",
      visibleRect: rect(0, 0, 70, 80),
      contextRect: rect(0, 0, 90, 100),
    }]);
  } finally {
    restoreDom();
  }
});

function createController({
  shortcutDialog = null,
  afterActionHintActivation = () => {},
  openConversationSwitcher = () => false,
  toggleTerminal = () => false,
  toggleSidePane = () => false,
  readSettings = () => ({ actionHintsEnabled: true }),
} = {}) {
  const workspace = Object.assign(new FakeEventTarget(), {
    dataset: {},
    contains: () => true,
  });
  return new KeyboardNavigationController({
    workspace,
    collectKeyboardNavigationContexts: () => [],
    shortcutDialog,
    afterActionHintActivation,
    openConversationSwitcher,
    toggleTerminal,
    toggleSidePane,
    readSettings,
  });
}

function hintContext(id, kind, { sessionBound = false } = {}) {
  const root = element();
  const dialog = element({
    open() {},
    close() {},
    allowsNativeActivation: () => false,
    ownsModal: () => false,
    updateInput() {},
    reconcileTargets: () => true,
  });
  const presentation = presentationOf({ dialog });
  root.contains = (candidate) =>
    candidate === root || candidate === dialog || candidate === presentation;
  return {
    id,
    kind,
    root,
    presentation,
    sessionBound,
    actionHints: {
      blocked: false,
      targets: [],
      mutationRoots: [],
      scrollRoots: [],
    },
    scroll: null,
    editing: null,
  };
}

// What a context shows its modes with, from the parts a test gives it.
function presentationOf({ dialog = null, hud = null, selector = null } = {}) {
  return element({
    actionHintDialog: () => dialog,
    scrollModeHud: () => hud,
    scrollSurfaceSelector: () => selector,
  });
}

function continuationController() {
  let hooks = 0;
  const order = [];
  const snapshot = { targets: [{ id: "model:high" }] };
  const controller = createController({
    afterActionHintActivation: () => {
      hooks += 1;
    },
  });
  controller.actionHints.prepareSnapshot = () => {
    order.push("capture");
    return snapshot;
  };
  controller.actionHints.startSession = (candidate) => {
    assert.equal(candidate, snapshot);
    order.push("start");
    return true;
  };
  return {
    controller,
    order,
    hooks: () => hooks,
    activate: (context) => {
      controller.actionHints.afterActivation(
        { id: "model", actionId: "task.model.choose", code: "M" },
        { context },
      );
      nextFrame();
    },
  };
}

function keyEvent(key, options = {}) {
  return {
    key,
    code: options.code ?? "",
    repeat: Boolean(options.repeat),
    ctrlKey: Boolean(options.ctrlKey),
    altKey: Boolean(options.altKey),
    metaKey: Boolean(options.metaKey),
    isComposing: false,
    prevented: false,
    stopped: false,

    preventDefault() {
      this.prevented = true;
    },

    stopPropagation() {
      this.stopped = true;
    },
  };
}

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    const listeners = this.listeners.get(type);
    listeners?.delete(listener);
    if (listeners?.size === 0) {
      this.listeners.delete(type);
    }
  }

  listenerCount(type = "") {
    if (type) {
      return this.listeners.get(type)?.size ?? 0;
    }
    return [...this.listeners.values()].reduce(
      (total, listeners) => total + listeners.size,
      0,
    );
  }
}

function installEventGlobals() {
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const documentTarget = Object.assign(new FakeEventTarget(), {
    activeElement: null,
    documentElement: null,
    modal: null,
    modals: null,
    popover: null,

    querySelector(selector) {
      if (selector === "dialog:modal") {
        return this.modal;
      }
      if (selector === ":popover-open") {
        return this.popover;
      }
      return null;
    },

    querySelectorAll(selector) {
      if (selector === "dialog:modal") {
        return this.modals ?? (this.modal ? [this.modal] : []);
      }
      if (selector === ":popover-open") {
        return this.popovers ?? (this.popover ? [this.popover] : []);
      }
      return [];
    },
  });
  const windowTarget = Object.assign(new FakeEventTarget(), {
    visualViewport: null,
  });
  const previousFrame = globalThis.requestAnimationFrame;
  globalThis.document = documentTarget;
  globalThis.window = windowTarget;
  frames = [];
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  return () => {
    restoreGlobal("document", previousDocument);
    restoreGlobal("window", previousWindow);
    restoreGlobal("requestAnimationFrame", previousFrame);
  };
}

let frames = [];

// Runs what the controller left for the next frame.
function nextFrame() {
  const pending = frames;
  frames = [];
  for (const callback of pending) {
    callback();
  }
}

function context(id, kind) {
  const root = element();
  const hud = element({ show() {}, close() {}, updateLabel() {} });
  const selector = scrollSelector();
  const presentation = presentationOf({ hud, selector });
  root.contains = (candidate) =>
    candidate === root ||
    candidate === hud ||
    candidate === selector ||
    candidate === presentation;
  return {
    id,
    kind,
    root,
    presentation,
    sessionBound: false,
    actionHints: null,
    scroll: {
      blocked: false,
      surfaces: [],
      mutationRoots: [],
      resizeElements: [],
      scrollRoots: [],
    },
    editing: null,
  };
}

function scrollSelector() {
  return element({
    open() {},
    close() {},
    ownsModal: () => false,
    allowsNativeActivation: () => false,
    updateInput() {},
    updateSurfaceLabels() {},
  });
}

function keyboardShortcutDialog({ onOpen = () => {} } = {}) {
  return element({
    openCalls: 0,
    closeCalls: 0,

    open() {
      this.openCalls += 1;
      onOpen();
      return true;
    },

    close() {
      this.closeCalls += 1;
      return true;
    },
  });
}

function element(properties = {}) {
  return Object.assign(new HTMLElement(), {
    closest: () => null,
    getRootNode: () => document,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
    }),
    getClientRects: () => [{}],
    matches: () => false,
    ...properties,
  });
}

function rect(left, top, right, bottom) {
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function restoreGlobal(name, value) {
  if (value === undefined) {
    delete globalThis[name];
  } else {
    globalThis[name] = value;
  }
}

function dispatchBeforeToggleOpen() {
  const listeners = document.listeners.get("beforetoggle") ?? [];
  assert.equal(listeners.size, 1);
  for (const listener of listeners) {
    listener({ newState: "open", target: element() });
  }
}
