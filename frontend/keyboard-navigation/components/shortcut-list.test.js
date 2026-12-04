import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../tests/support/lit-template.js";
import { KEYBOARD_SHORTCUT_HELP_SECTIONS } from "../shortcuts.js";

const registry = installCustomElementUnitRegistry();
await import("./shortcut-list.js");
const shortcutList = registry.element(
  "caffold-keyboard-shortcut-list",
).prototype;
after(() => registry.restore());

const owner = { innerHTML: templateHtml(shortcutList.render()) };

test("draws every shortcut section from the shared keymap", () => {
  for (const { title, rows } of KEYBOARD_SHORTCUT_HELP_SECTIONS) {
    assert.match(owner.innerHTML, new RegExp(`>${escapePattern(title)}<`));
    for (const { keys, description } of rows) {
      assert.match(
        owner.innerHTML,
        new RegExp(`>${escapePattern(description)}<`),
      );
      for (const key of keys) {
        assert.match(
          owner.innerHTML,
          new RegExp(`<kbd dir="ltr">${escapePattern(key)}</kbd>`),
        );
      }
    }
  }
});

test("joins a key combination's keys with or, under its description and above its note", () => {
  const combinations = KEYBOARD_SHORTCUT_HELP_SECTIONS.at(-1);

  const section = owner.innerHTML.slice(
    owner.innerHTML.indexOf(`<h3>${combinations.title}</h3>`),
  );
  assert.match(section, new RegExp(`</h3>\\s*<p>${escapePattern(combinations.description)}</p>`));
  assert.match(section, /<kbd dir="ltr">⌘J<\/kbd><span class="keyboard-shortcut-or">or<\/span><kbd dir="ltr">Ctrl\+`<\/kbd>/);
  assert.match(section, new RegExp(`</dl>\\s*<p>${escapePattern(combinations.note)}</p>`));
  // The pairs of the other sections, such as J and K, keep their slash.
  assert.match(owner.innerHTML, /<kbd dir="ltr">J<\/kbd><span aria-hidden="true">\/<\/span><kbd dir="ltr">K<\/kbd>/);
});

function escapePattern(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
