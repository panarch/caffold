import assert from "node:assert/strict";
import test from "node:test";

const settingsModuleUrl = new URL("./settings.js", import.meta.url);

async function importFreshSettings(label) {
  const url = new URL(settingsModuleUrl);
  url.searchParams.set("test", `${label}-${Date.now()}-${Math.random()}`);
  return import(url.href);
}

test("normalizes settings, malformed input, ranges, steps, and file order", async () => {
  const { DEFAULT_SETTINGS, normalizeSettings } =
    await importFreshSettings("normalization");

  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(
    normalizeSettings({
      interfaceScalePercent: "105",
      conversationTextPx: Number.NaN,
      codeTextPx: Number.POSITIVE_INFINITY,
    }),
    DEFAULT_SETTINGS,
  );

  assert.deepEqual(
    normalizeSettings({
      themeMode: "dark",
      uiTypefacePreset: "pretendard",
      codeTypefacePreset: "Noto Sans Mono CJK KR",
      interfaceScalePercent: 117,
      conversationTextPx: 12.5,
      codeTextPx: 26.4,
      fileSortMode: "name",
      fileTreeDirection: "rtl",
      actionHintsEnabled: false,
    }),
    {
      themeMode: "dark",
      uiTypefacePreset: "pretendard",
      codeTypefacePreset: "geist-mono-nerd-font",
      interfaceScalePercent: 115,
      conversationTextPx: 13,
      codeTextPx: 24,
      fileSortMode: "name",
      fileTreeDirection: "rtl",
      actionHintsEnabled: false,
    },
  );

  assert.deepEqual(
    normalizeSettings({
      themeMode: "sepia",
      uiTypefacePreset: "../fonts",
      codeTypefacePreset: "upload-6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f",
      interfaceScalePercent: 118,
      conversationTextPx: 19.6,
      codeTextPx: 7.2,
      fileTreeDirection: "auto",
      actionHintsEnabled: "false",
    }),
    {
      themeMode: "system",
      uiTypefacePreset: "geist-sans",
      codeTypefacePreset: "upload-6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f",
      interfaceScalePercent: 120,
      conversationTextPx: 20,
      codeTextPx: 8,
      fileSortMode: "folders-first",
      fileTreeDirection: "ltr",
      actionHintsEnabled: true,
    },
  );
});

test("drops obsolete fields instead of maintaining a migration layer", async () => {
  const { DEFAULT_SETTINGS, normalizeSettings } =
    await importFreshSettings("obsolete-fields");

  assert.deepEqual(
    normalizeSettings({
      fileTreeSize: "large",
      taskListSize: "compact",
      taskDetailSize: "large",
      codeSize: "default",
    }),
    DEFAULT_SETTINGS,
  );
});

test("initial load rewrites obsolete state without publishing a change", async () => {
  const stored = JSON.stringify({
    fileTreeSize: "compact",
    taskListSize: "large",
    taskDetailSize: "large",
    codeSize: "compact",
  });
  const writes = [];
  const events = [];
  const properties = new Map();

  await withBrowserGlobals(
    {
      getItem: () => stored,
      setItem: (key, value) => writes.push([key, JSON.parse(value)]),
    },
    events,
    properties,
    async () => {
      const settings = await importFreshSettings("initial-load");
      assert.deepEqual(settings.getSettings(), settings.DEFAULT_SETTINGS);
    },
  );

  assert.deepEqual(events, []);
  assert.deepEqual(writes, [
    [
      "caffold:settings",
      {
        themeMode: "system",
        uiTypefacePreset: "geist-sans",
        codeTypefacePreset: "geist-mono-nerd-font",
        interfaceScalePercent: 100,
        conversationTextPx: 14,
        codeTextPx: 13,
        fileSortMode: "folders-first",
        fileTreeDirection: "ltr",
        actionHintsEnabled: true,
      },
    ],
  ]);
  assert.equal(properties.get("--interface-scale"), "1");
  assert.equal(properties.get("--conversation-font-size"), "14px");
  assert.equal(properties.get("--code-font-size"), "13px");
  assert.match(properties.get("--font-ui"), /Caffold Geist Sans/);
  assert.match(properties.get("--font-code"), /Caffold GeistMono Nerd Font/);
});

test("malformed storage resets and persists the defaults silently", async () => {
  const writes = [];
  const events = [];
  const properties = new Map();

  await withBrowserGlobals(
    {
      getItem: () => "{not-json",
      setItem: (key, value) => writes.push([key, JSON.parse(value)]),
    },
    events,
    properties,
    async () => {
      const settings = await importFreshSettings("malformed-storage");
      assert.deepEqual(settings.getSettings(), settings.DEFAULT_SETTINGS);
    },
  );

  assert.deepEqual(events, []);
  assert.deepEqual(writes, [
    [
      "caffold:settings",
      {
        themeMode: "system",
        uiTypefacePreset: "geist-sans",
        codeTypefacePreset: "geist-mono-nerd-font",
        interfaceScalePercent: 100,
        conversationTextPx: 14,
        codeTextPx: 13,
        fileSortMode: "folders-first",
        fileTreeDirection: "ltr",
        actionHintsEnabled: true,
      },
    ],
  ]);
});

test("appearance reset preserves fonts, file settings, and Action Hint preferences", async () => {
  const events = [];
  const properties = new Map();

  await withBrowserGlobals(
    {
      getItem: () => null,
      setItem: () => {},
    },
    events,
    properties,
    async () => {
      const settings = await importFreshSettings("updates");
      settings.setFileSortMode("name");
      settings.setFileTreeDirection("rtl");
      settings.setActionHintsEnabled(false);
      settings.setAppearanceRangeSetting("interfaceScalePercent", 113);
      settings.setAppearanceRangeSetting("conversationTextPx", 19.6);
      settings.resetAppearanceRangeSetting("conversationTextPx");
      settings.setCodeTypefacePreset("system-mono");
      settings.resetAppearanceSettings();

      assert.deepEqual(settings.getSettings(), {
        ...settings.DEFAULT_SETTINGS,
        codeTypefacePreset: "system-mono",
        fileSortMode: "name",
        fileTreeDirection: "rtl",
        actionHintsEnabled: false,
      });
    },
  );

  assert.equal(events.length, 8);
  assert.deepEqual(events[0].detail.settings, {
    themeMode: "system",
    uiTypefacePreset: "geist-sans",
    codeTypefacePreset: "geist-mono-nerd-font",
    interfaceScalePercent: 100,
    conversationTextPx: 14,
    codeTextPx: 13,
    fileSortMode: "name",
    fileTreeDirection: "ltr",
    actionHintsEnabled: true,
  });
  assert.equal(events[1].detail.settings.fileTreeDirection, "rtl");
  assert.equal(properties.get("--interface-scale"), "1");
  assert.equal(properties.get("--conversation-font-size"), "14px");
  assert.equal(properties.get("--code-font-size"), "13px");
});

test("invalid file ordering values normalize to folders first", async () => {
  const events = [];
  const properties = new Map();

  await withBrowserGlobals(
    {
      getItem: () => JSON.stringify({ fileSortMode: "unknown" }),
      setItem: () => {},
    },
    events,
    properties,
    async () => {
      const settings = await importFreshSettings("invalid-file-order");
      assert.equal(settings.getSettings().fileSortMode, "folders-first");
      settings.setFileSortMode("name");
      assert.equal(settings.getSettings().fileSortMode, "name");
      settings.setFileSortMode(false);
      assert.equal(settings.getSettings().fileSortMode, "folders-first");
    },
  );

  assert.deepEqual(
    events.map((event) => event.detail.settings.fileSortMode),
    ["name", "folders-first"],
  );
});

test("file tree direction loads, persists and publishes a normalized value", async () => {
  const events = [];
  const writes = [];

  await withBrowserGlobals(
    {
      getItem: () => JSON.stringify({ fileTreeDirection: "rtl" }),
      setItem: (key, value) => writes.push([key, JSON.parse(value)]),
    },
    events,
    new Map(),
    async () => {
      const settings = await importFreshSettings("file-tree-direction");
      assert.equal(settings.getSettings().fileTreeDirection, "rtl");
      assert.equal(writes[0][1].fileTreeDirection, "rtl");

      settings.setFileTreeDirection("ltr");
      assert.equal(settings.getSettings().fileTreeDirection, "ltr");
      assert.equal(writes[1][1].fileTreeDirection, "ltr");
      assert.equal(events[0].detail.settings.fileTreeDirection, "ltr");

      settings.setFileTreeDirection("rtl");
      assert.equal(writes[2][1].fileTreeDirection, "rtl");
      assert.equal(events[1].detail.settings.fileTreeDirection, "rtl");

      settings.setFileTreeDirection("auto");
      assert.equal(settings.getSettings().fileTreeDirection, "ltr");
      assert.equal(writes[3][1].fileTreeDirection, "ltr");
      assert.equal(events[2].detail.settings.fileTreeDirection, "ltr");
    },
  );
});

test("Action Hints default on and boolean updates persist and publish", async () => {
  const events = [];
  const writes = [];
  const properties = new Map();

  await withBrowserGlobals(
    {
      getItem: () => null,
      setItem: (key, value) => writes.push([key, JSON.parse(value)]),
    },
    events,
    properties,
    async () => {
      const settings = await importFreshSettings("action-hints");
      assert.equal(settings.getSettings().actionHintsEnabled, true);
      settings.setActionHintsEnabled(false);
      assert.equal(settings.getSettings().actionHintsEnabled, false);
      settings.setActionHintsEnabled(true);
      assert.equal(settings.getSettings().actionHintsEnabled, true);
    },
  );

  assert.deepEqual(
    events.map((event) => event.detail.settings.actionHintsEnabled),
    [false, true],
  );
  assert.equal(writes.at(-2)[1].actionHintsEnabled, false);
  assert.equal(writes.at(-1)[1].actionHintsEnabled, true);
});

test("storage failure does not roll back the live session value", async () => {
  const events = [];
  const properties = new Map();

  await withBrowserGlobals(
    {
      getItem: () => null,
      setItem: () => {
        throw new Error("storage unavailable");
      },
    },
    events,
    properties,
    async () => {
      const settings = await importFreshSettings("storage-failure");
      settings.setAppearanceRangeSetting("codeTextPx", 18);
      assert.equal(settings.getSettings().codeTextPx, 18);
    },
  );

  assert.equal(events.length, 1);
  assert.equal(properties.get("--code-font-size"), "18px");
});

test("theme updates apply, normalize, persist, and publish settings", async () => {
  const events = [];
  const properties = new Map();

  await withBrowserGlobals(
    {
      getItem: () => null,
      setItem: () => {},
    },
    events,
    properties,
    async () => {
      const settings = await importFreshSettings("theme-updates");
      settings.setThemeMode("dark");
      assert.equal(settings.getSettings().themeMode, "dark");
      assert.equal(document.documentElement.dataset.theme, "dark");
      assert.equal(document.documentElement.style.colorScheme, "dark");

      settings.setThemeMode("unknown");
      assert.equal(settings.getSettings().themeMode, "system");
      assert.equal(document.documentElement.dataset.theme, "light");
    },
  );

  assert.deepEqual(
    events.map((event) => event.type),
    [
      "caffold:theme-change",
      "caffold:settings-change",
      "caffold:theme-change",
      "caffold:settings-change",
    ],
  );
});

test("changes one typeface axis without disturbing the other", async () => {
  const events = [];
  const properties = new Map();

  await withBrowserGlobals(
    {
      getItem: () => null,
      setItem: () => {},
    },
    events,
    properties,
    async () => {
      const settings = await importFreshSettings("typeface-axes");

      settings.setUiTypefacePreset("system");
      assert.equal(settings.getSettings().uiTypefacePreset, "system");
      assert.equal(
        settings.getSettings().codeTypefacePreset,
        "geist-mono-nerd-font",
      );
      assert.equal(properties.get("--font-ui"), "system-ui, sans-serif");
      assert.match(properties.get("--font-code"), /Caffold GeistMono Nerd Font/);

      settings.setCodeTypefacePreset("system-mono");
      assert.equal(settings.getSettings().uiTypefacePreset, "system");
      assert.equal(properties.get("--font-ui"), "system-ui, sans-serif");
      assert.equal(properties.get("--font-code"), "ui-monospace, monospace");

      // A font the host serves stays chosen, and the axis keeps drawing with
      // its current font until the host's answer arrives. This host cannot
      // be reached, so the axis falls back to its built-in font.
      settings.setCodeTypefacePreset("d2-coding");
      assert.equal(settings.getSettings().codeTypefacePreset, "d2-coding");
      assert.equal(settings.getSettings().uiTypefacePreset, "system");
      assert.equal(properties.get("--font-code"), "ui-monospace, monospace");

      await new Promise((resolve) => setImmediate(resolve));
      assert.match(properties.get("--font-code"), /^"Caffold GeistMono Nerd Font"/);
      assert.equal(properties.get("--font-ui"), "system-ui, sans-serif");
      assert.deepEqual(
        events
          .filter((event) => event.type === "caffold:typeface-change")
          .map((event) => event.detail),
        [{ role: "code", id: "d2-coding", outcome: "unavailable" }],
      );

      settings.setUiTypefacePreset("Not a font");
      assert.equal(settings.getSettings().uiTypefacePreset, "geist-sans");
    },
  );
});

async function withBrowserGlobals(localStorage, events, properties, run) {
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    CustomEvent: globalThis.CustomEvent,
  };

  class TestCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  globalThis.window = {
    localStorage,
    dispatchEvent: (event) => {
      events.push(event);
      return true;
    },
  };
  globalThis.document = {
    documentElement: {
      dataset: {},
      style: {
        setProperty: (name, value) => properties.set(name, value),
      },
    },
  };
  globalThis.CustomEvent = TestCustomEvent;

  try {
    await run();
  } finally {
    restoreGlobal("window", previous.window);
    restoreGlobal("document", previous.document);
    restoreGlobal("CustomEvent", previous.CustomEvent);
  }
}

function restoreGlobal(name, value) {
  if (value === undefined) {
    delete globalThis[name];
    return;
  }
  globalThis[name] = value;
}
