import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { applyDisplayLocale } from "./localization.js";
import { sourceUrl } from "./tests/support/source-url.js";

const moduleUrl = new URL("./fonts.js", import.meta.url);

async function importFreshFonts(label) {
  const url = new URL(moduleUrl);
  url.searchParams.set("test", `${label}-${Date.now()}-${Math.random()}`);
  return import(url.href);
}

async function readFontFaces() {
  const stylesheet = await readFile(
    sourceUrl(new URL("./styles.css", import.meta.url)),
    "utf8",
  );
  return [...stylesheet.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(
    ([, body]) => body,
  );
}

function bundledFamily(preset) {
  const [family] = preset.stack.split(", ");
  return family.startsWith('"') ? family : null;
}

function assertBundledFile(face, family) {
  const [, file] = face.match(/url\("\.\/fonts\/([^"]+)"\)/);
  assert.ok(
    existsSync(sourceUrl(new URL(`./assets/fonts/${file}`, import.meta.url))),
    `${family} names ${file}, which is not bundled`,
  );
}

test("a downloaded font keeps its registered CSS family across language changes", async (t) => {
  const { hostTypefaceFamily } = await importFreshFonts("language");
  assert.equal(hostTypefaceFamily("source-code"), "Caffold font source-code");
  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.equal(hostTypefaceFamily("source-code"), "Caffold font source-code");
});

test("ships Geist and the system fonts, and only those", async () => {
  const {
    CODE_TYPEFACE_PRESETS,
    DEFAULT_CODE_TYPEFACE_PRESET,
    DEFAULT_UI_TYPEFACE_PRESET,
    UI_TYPEFACE_PRESETS,
  } = await importFreshFonts("registry");

  assert.equal(DEFAULT_UI_TYPEFACE_PRESET, "geist-sans");
  assert.equal(DEFAULT_CODE_TYPEFACE_PRESET, "geist-mono-nerd-font");
  assert.deepEqual(Object.keys(UI_TYPEFACE_PRESETS), ["geist-sans", "system"]);
  assert.deepEqual(Object.keys(CODE_TYPEFACE_PRESETS), [
    "system-mono",
    "geist-mono-nerd-font",
  ]);
  assert.deepEqual(
    Object.values(CODE_TYPEFACE_PRESETS)
      .filter((preset) => preset.nerdFont)
      .map((preset) => preset.label),
    ["GeistMono Nerd Font"],
  );
  assert.equal(UI_TYPEFACE_PRESETS["system"].stack, "system-ui, sans-serif");
  assert.equal(
    CODE_TYPEFACE_PRESETS["system-mono"].stack,
    "ui-monospace, monospace",
  );
});

test("accepts a built-in font or the id of a font the host serves", async () => {
  const { normalizeCodeTypefacePreset, normalizeUiTypefacePreset } =
    await importFreshFonts("normalize");

  assert.equal(normalizeUiTypefacePreset("system"), "system");
  assert.equal(normalizeCodeTypefacePreset("system-mono"), "system-mono");
  assert.equal(normalizeCodeTypefacePreset("jetbrains-mono"), "jetbrains-mono");
  assert.equal(normalizeUiTypefacePreset("0xproto-nerd-font"), "0xproto-nerd-font");
  const upload = "upload-6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";
  assert.equal(normalizeCodeTypefacePreset(upload), upload);
  for (const value of ["Unknown Font", "", "../fonts", "jetbrains_mono", "-mono", 42, null]) {
    assert.equal(normalizeUiTypefacePreset(value), "geist-sans", `${value}`);
    assert.equal(normalizeCodeTypefacePreset(value), "geist-mono-nerd-font", `${value}`);
  }
});

test("backs every bundled interface preset with one variable face", async () => {
  const { UI_TYPEFACE_PRESETS } = await importFreshFonts("ui-faces");
  const faces = await readFontFaces();

  for (const preset of Object.values(UI_TYPEFACE_PRESETS)) {
    const family = bundledFamily(preset);
    if (!family) {
      continue;
    }

    const matching = faces.filter((body) =>
      body.includes(`font-family: ${family};`),
    );
    assert.equal(matching.length, 1, `${family} needs exactly one @font-face`);
    assert.match(
      matching[0],
      /font-weight: \d+ \d+;/,
      `${family} must declare a weight range`,
    );
    assertBundledFile(matching[0], family);
  }
});

test("backs every bundled code preset with static regular and bold faces", async () => {
  const { CODE_TYPEFACE_PRESETS } = await importFreshFonts("code-faces");
  const faces = await readFontFaces();

  for (const preset of Object.values(CODE_TYPEFACE_PRESETS)) {
    const family = bundledFamily(preset);
    if (!family) {
      continue;
    }

    for (const weight of ["400", "700"]) {
      const face = faces.find(
        (body) =>
          body.includes(`font-family: ${family};`) &&
          body.includes(`font-weight: ${weight};`),
      );
      assert.ok(face, `${family} is missing a ${weight} @font-face`);
      assertBundledFile(face, family);
    }
  }
});

test("the index preloads exactly the faces the default presets name", async () => {
  const {
    CODE_TYPEFACE_PRESETS,
    DEFAULT_CODE_TYPEFACE_PRESET,
    DEFAULT_UI_TYPEFACE_PRESET,
    UI_TYPEFACE_PRESETS,
  } = await importFreshFonts("preloads");
  const index = await readFile(
    sourceUrl(new URL("./index.html", import.meta.url)),
    "utf8",
  );
  const faces = new Map();
  for (const body of await readFontFaces()) {
    const family = body.match(/font-family:\s*("[^"]+")/)?.[1];
    const file = body.match(/url\("\.\/fonts\/([^"]+)"\)/)?.[1];
    if (family && file) {
      faces.set(family, [...(faces.get(family) ?? []), file]);
    }
  }
  const expected = [
    UI_TYPEFACE_PRESETS[DEFAULT_UI_TYPEFACE_PRESET],
    CODE_TYPEFACE_PRESETS[DEFAULT_CODE_TYPEFACE_PRESET],
  ].flatMap((preset) => faces.get(preset.stack.split(", ")[0]) ?? []);

  assert.ok(expected.length > 0, "default presets must name bundled faces");
  assert.deepEqual(
    [...index.matchAll(/href="\/assets\/fonts\/([^"]+)"/g)].map(
      ([, name]) => name,
    ),
    expected,
  );
});

test("applies each built-in font to its own token without touching the other", async () => {
  const { applyCodeTypefacePreset, applyUiTypefacePreset } =
    await importFreshFonts("roles");
  const properties = new Map();
  const root = {
    dataset: {},
    style: {
      setProperty: (name, value) => properties.set(name, value),
    },
  };

  applyUiTypefacePreset("system", root);

  assert.deepEqual([...properties.keys()], ["--font-ui"]);
  assert.equal(properties.get("--font-ui"), "system-ui, sans-serif");
  assert.equal(root.dataset.uiTypefacePreset, "system");
  assert.equal(root.dataset.codeTypefacePreset, undefined);

  applyCodeTypefacePreset("system-mono", root);

  assert.equal(properties.get("--font-code"), "ui-monospace, monospace");
  assert.equal(properties.get("--font-ui"), "system-ui, sans-serif");
  assert.equal(root.dataset.codeTypefacePreset, "system-mono");
});

const JETBRAINS_FACES = [
  { url: "/api/fonts/files/regular", weight: "400", format: "woff2" },
  { url: "/api/fonts/files/bold", weight: "700", format: "woff2" },
];
const JETBRAINS_STACK =
  '"Caffold font jetbrains-mono", "Caffold GeistMono Nerd Font", ui-monospace, monospace';

// A browser with a host that answers face requests from `answers`, by font id.
// An answer that is a promise holds the request until it settles; `null`
// answers 404. Faces whose URL is in `unreadable` fail to load.
async function withHostFonts({ answers = {}, stored = {}, unreadable = [] }, run) {
  const previous = Object.fromEntries(
    ["window", "document", "fetch", "FontFace", "localStorage"].map((name) => [
      name,
      globalThis[name],
    ]),
  );
  const events = [];
  const requests = [];
  const registered = new Set();
  const storage = new Map(
    Object.keys(stored).length > 0
      ? [["caffold:font-faces", JSON.stringify(stored)]]
      : [],
  );

  globalThis.window = {
    location: { origin: "http://127.0.0.1:5178" },
    dispatchEvent: (event) => {
      if (event.type === "caffold:typeface-change") events.push(event.detail);
      return true;
    },
  };
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  globalThis.document = {
    fonts: {
      forEach: (visit) => [...registered].forEach(visit),
      add: (face) => registered.add(face),
      delete: (face) => registered.delete(face),
    },
  };
  globalThis.FontFace = class {
    constructor(family, source, descriptors) {
      Object.assign(this, { family, source, ...descriptors });
    }

    load() {
      return unreadable.some((url) => this.source.includes(url))
        ? Promise.reject(new DOMException("bad font", "NetworkError"))
        : Promise.resolve(this);
    }
  };
  globalThis.fetch = async (url) => {
    const id = decodeURIComponent(`${url}`.match(/\/api\/fonts\/([^/]+)\/faces$/)[1]);
    requests.push(id);
    const answer = await answers[id];
    return answer === null || answer === undefined
      ? new Response(JSON.stringify({ error: { code: "font_not_found" } }), { status: 404 })
      : new Response(JSON.stringify({ faces: answer }), { status: 200 });
  };

  const properties = new Map();
  const root = {
    dataset: {},
    style: { setProperty: (name, value) => properties.set(name, value) },
  };
  try {
    await run({ root, properties, events, requests, registered, storage });
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
}

function settled() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("draws with a host font only once its faces have loaded", async () => {
  const fonts = await importFreshFonts("host-ready");
  let answer;
  const held = new Promise((resolve) => {
    answer = resolve;
  });
  await withHostFonts({ answers: { "jetbrains-mono": held } }, async (browser) => {
    fonts.applyCodeTypefacePreset("system-mono", browser.root);
    fonts.applyCodeTypefacePreset("jetbrains-mono", browser.root);

    assert.equal(browser.root.dataset.codeTypefacePreset, "jetbrains-mono");
    assert.equal(browser.properties.get("--font-code"), "ui-monospace, monospace");
    assert.equal(fonts.hostTypefaceOutcome("code"), "loading");

    answer(JETBRAINS_FACES);
    await settled();
    assert.equal(browser.properties.get("--font-code"), JETBRAINS_STACK);
    assert.deepEqual(browser.events, [
      { role: "code", id: "jetbrains-mono", outcome: "ready" },
    ]);
    assert.deepEqual(
      [...browser.registered].map((face) => [face.family, face.weight, face.source]),
      [
        ["Caffold font jetbrains-mono", "400", 'url("/api/fonts/files/regular") format("woff2")'],
        ["Caffold font jetbrains-mono", "700", 'url("/api/fonts/files/bold") format("woff2")'],
      ],
    );
    assert.deepEqual(JSON.parse(browser.storage.get("caffold:font-faces")), {
      "jetbrains-mono": JETBRAINS_FACES,
    });

    fonts.applyCodeTypefacePreset("jetbrains-mono", browser.root);
    await settled();
    assert.deepEqual(browser.requests, ["jetbrains-mono"]);
  });
});

test("falls back to the built-in font when the host lacks the font or the browser cannot read it", async () => {
  const fonts = await importFreshFonts("host-unusable");
  await withHostFonts(
    {
      answers: { "jetbrains-mono": null, "upload-6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f": JETBRAINS_FACES },
      unreadable: ["/api/fonts/files/bold"],
    },
    async (browser) => {
      fonts.applyCodeTypefacePreset("jetbrains-mono", browser.root);
      await settled();
      assert.match(browser.properties.get("--font-code"), /^"Caffold GeistMono Nerd Font"/);
      assert.equal(fonts.hostTypefaceOutcome("code"), "unavailable");

      fonts.applyUiTypefacePreset("upload-6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f", browser.root);
      await settled();
      assert.match(browser.properties.get("--font-ui"), /^"Caffold Geist Sans"/);
      assert.equal(fonts.hostTypefaceOutcome("ui"), "unreadable");
      assert.equal(browser.registered.size, 0);
      assert.deepEqual(
        browser.events.map((event) => event.outcome),
        ["unavailable", "unreadable"],
      );
    },
  );
});

test("starts drawing with the faces it kept, then follows the host's answer", async () => {
  const fonts = await importFreshFonts("host-cached");
  let answer;
  const held = new Promise((resolve) => {
    answer = resolve;
  });
  await withHostFonts(
    { answers: { "jetbrains-mono": held }, stored: { "jetbrains-mono": JETBRAINS_FACES } },
    async (browser) => {
      fonts.applyCodeTypefacePreset("jetbrains-mono", browser.root);
      await settled();
      assert.equal(browser.properties.get("--font-code"), JETBRAINS_STACK);

      // Another browser deleted the font from the host meanwhile.
      answer(null);
      await settled();
      assert.match(browser.properties.get("--font-code"), /^"Caffold GeistMono Nerd Font"/);
      assert.equal(fonts.hostTypefaceOutcome("code"), "unavailable");
      assert.deepEqual(JSON.parse(browser.storage.get("caffold:font-faces")), {});
    },
  );
});

test("a newer choice wins over a host font still loading, and a retry loads it later", async () => {
  const fonts = await importFreshFonts("host-stale");
  let answer;
  const held = new Promise((resolve) => {
    answer = resolve;
  });
  const answers = { "jetbrains-mono": held };
  await withHostFonts({ answers }, async (browser) => {
    fonts.applyCodeTypefacePreset("jetbrains-mono", browser.root);
    fonts.applyCodeTypefacePreset("system-mono", browser.root);
    answer(JETBRAINS_FACES);
    await settled();
    assert.equal(browser.properties.get("--font-code"), "ui-monospace, monospace");
    assert.deepEqual(browser.events, []);

    answers["d2-coding"] = null;
    fonts.applyCodeTypefacePreset("d2-coding", browser.root);
    await settled();
    assert.equal(fonts.hostTypefaceOutcome("code"), "unavailable");
    fonts.retryHostTypefaces(new Set(["jetbrains-mono"]), browser.root);
    await settled();
    assert.equal(fonts.hostTypefaceOutcome("code"), "unavailable");

    answers["d2-coding"] = JETBRAINS_FACES;
    fonts.retryHostTypefaces(new Set(["d2-coding"]), browser.root);
    await settled();
    assert.equal(fonts.hostTypefaceOutcome("code"), "ready");
    assert.match(browser.properties.get("--font-code"), /^"Caffold font d2-coding"/);
  });
});
