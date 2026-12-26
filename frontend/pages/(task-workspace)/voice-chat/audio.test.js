import assert from "node:assert/strict";
import test from "node:test";

import { Playback } from "./audio.js";

test("a persistent player pause triggers one recovery per hidden period", (t) => {
  const previous = globalThis.document;
  globalThis.document = { visibilityState: "hidden" };
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });

  const speaker = { paused: true };
  const output = { speaker, context: { state: "running" } };
  const recover = t.mock.fn();
  const watch = () => Playback.prototype.watchHiddenPause.call(output, recover);

  watch();
  speaker.onpause();
  speaker.onpause?.();
  assert.equal(recover.mock.callCount(), 1);

  document.visibilityState = "visible";
  watch();
  speaker.onpause?.();
  assert.equal(recover.mock.callCount(), 1);

  document.visibilityState = "hidden";
  watch();
  speaker.onpause();
  assert.equal(recover.mock.callCount(), 2);
});
