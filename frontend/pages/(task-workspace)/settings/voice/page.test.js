import assert from "node:assert/strict";
import test, { after } from "node:test";

import { installCustomElementUnitRegistry } from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./page.js");
const voicePage = registry.element("caffold-settings-voice-page").prototype;
after(() => registry.restore());

function settings({ selected = "whisper", whisper = {} } = {}) {
  return {
    selected,
    whisper: {
      model: "large-v3-turbo",
      bytes: 1_624_555_275,
      installed: false,
      downloading: false,
      downloadError: null,
      ...whisper,
    },
    openai: { model: "gpt-transcribe", keyConfigured: false },
    gemini: { model: "gemini-transcribe-1", keyConfigured: false },
    grok: { model: "grok-voice-transcribe-2.0", keyConfigured: false },
    keywords: [],
  };
}

function whisperSetup(current) {
  const { setup } = voicePage.providerRows(current).find(({ id }) => id === "whisper");
  const { status, needed = false, action } = setup;
  return [status, needed, action];
}

test("the Whisper row follows its model from missing to installed", () => {
  assert.deepEqual(whisperSetup(settings()), ["Not downloaded (1.5 GB)", true, "Download"]);
  assert.deepEqual(whisperSetup(settings({ selected: "openai" })), [
    "Not downloaded (1.5 GB)",
    false,
    "Download",
  ]);
  assert.deepEqual(whisperSetup(settings({ whisper: { downloading: true } })), [
    "Downloading (1.5 GB)",
    false,
    "Cancel download",
  ]);
  assert.deepEqual(whisperSetup(settings({ whisper: { installed: true } })), [
    "Downloaded",
    false,
    "Delete model",
  ]);
});

test("rows keep their places, saying nothing about a key or model, until the settings are read", () => {
  const rows = voicePage.providerRows(null);
  assert.deepEqual(
    rows.map((row) => row.id),
    ["whisper", "openai", "gemini", "grok"],
  );
  assert.ok(rows.every(({ key, setup }) => key?.saved === undefined && setup === undefined));
});
