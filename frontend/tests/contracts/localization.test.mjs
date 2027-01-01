import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { displayLanguages } from "../../localization.ts";

const root = new URL("../../", import.meta.url);
const locales = Object.keys(displayLanguages).sort();
const slots = (value) => [...new Set(value.match(/\{\w+\}/g) ?? [])].sort();

function* productionSources() {
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && !["node_modules", "tests"].includes(entry.name)) {
        pending.push(new URL(entry.name + "/", directory));
      }
      if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
        yield new URL(entry.name, directory);
      }
    }
  }
}

test("every frontend message has text and the same named slots in every display language", async () => {
  for (const url of productionSources()) {
    if (!url.pathname.endsWith(".locale.ts")) continue;
    const { copy } = await import(url);
    for (const [key, translations] of Object.entries(copy)) {
      const location = url.href.slice(root.href.length) + ": " + key;
      assert.deepEqual(Object.keys(translations).sort(), locales, location);
      for (const locale of locales) {
        assert.ok(translations[locale].trim(), location + " " + locale);
        assert.deepEqual(slots(translations[locale]), slots(translations.en), location);
      }
    }
  }
});

test("each locale module is imported only by the adjacent owner with the same name", () => {
  const localesOnDisk = new Set();
  const owned = new Set();
  for (const url of productionSources()) {
    if (url.pathname.endsWith(".locale.ts")) localesOnDisk.add(url.href);
    const source = readFileSync(url, "utf8");
    for (const [, specifier] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+\.locale\.js)["']/g)) {
      const name = url.pathname.split("/").at(-1).slice(0, -3);
      assert.equal(specifier, "./" + name + ".locale.js", url.pathname);
      owned.add(new URL(specifier.replace(/\.js$/, ".ts"), url).href);
    }
  }
  // Standalone documents can show errors even when app assets cannot load.
  for (const name of ["entry", "preview"]) {
    const html = readFileSync(new URL(name + ".html", root), "utf8");
    assert.ok(html.includes(`{{${name.toUpperCase()}_COPY}}`));
    owned.add(new URL(name + ".locale.ts", root).href);
  }
  assert.ok(owned.size > 0);
  assert.deepEqual(owned, localesOnDisk);
});
