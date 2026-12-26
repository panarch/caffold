import assert from "node:assert/strict";
import test from "node:test";
import { VoiceInput } from "./voice-input.js";
import { VoiceRecorder } from "./voice-recorder.js";

test("an unsupported microphone ignores settings until the Composer connects again", async (t) => {
  const input = voiceInput(t);
  window.isSecureContext = false;
  const read = t.mock.method(globalThis, "fetch", () => Response.json({ ready: false }));

  await input.connect();
  assert.equal(input.snapshot.phase, "unavailable");
  window.dispatchEvent(new Event("caffold:voice-settings-changed"));
  assert.equal(read.mock.callCount(), 0);

  input.disconnect();
  window.isSecureContext = true;
  await input.connect();
  assert.equal(read.mock.callCount(), 1);
  assert.equal(input.snapshot.phase, "notReady");

  const start = t.mock.method(VoiceRecorder.prototype, "start", async () => {});
  await input.start(assert.fail);
  assert.equal(start.mock.callCount(), 0);
});

test("a replaced status read cannot change the readiness of the new connection", async (t) => {
  const input = voiceInput(t);
  const old = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", () => Response.json({ ready: true, maxRecordingSeconds: 17 }));
  fetch.mock.mockImplementationOnce(() => old.promise);

  const reading = input.connect();
  assert.equal(input.snapshot.phase, "checking");

  const oldSignal = fetch.mock.calls[0].arguments[1].signal;
  input.disconnect();
  assert.equal(oldSignal?.aborted, true);
  window.dispatchEvent(new Event("caffold:voice-settings-changed"));
  assert.equal(fetch.mock.callCount(), 1);

  await input.connect();
  assert.equal(input.snapshot.phase, "idle");
  assert.equal(input.snapshot.maxRecordingSeconds, 17);

  old.reject(new Error("old read failed"));
  await reading;
  assert.equal(input.snapshot.phase, "idle");
  assert.equal(input.snapshot.error, "");
});

test("a settings change supersedes the status read already in flight", async (t) => {
  const settingsApplied = Promise.withResolvers();
  const input = voiceInput(t, { changed() {
    if (input.snapshot.phase === "notReady") settingsApplied.resolve();
  } });
  const old = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", () => Response.json({ ready: false, maxRecordingSeconds: 12 }));
  fetch.mock.mockImplementationOnce(() => old.promise);

  const firstRead = input.connect();
  const oldSignal = fetch.mock.calls[0].arguments[1].signal;

  window.dispatchEvent(new Event("caffold:voice-settings-changed"));
  await settingsApplied.promise;
  assert.equal(oldSignal.aborted, true);

  old.resolve(Response.json({ ready: true, maxRecordingSeconds: 1 }));
  await firstRead;
  assert.equal(input.snapshot.phase, "notReady");
  assert.equal(input.snapshot.maxRecordingSeconds, 12);
});

test("capture ends before transcription, including cancellation and permission failure", async (t) => {
  const captures = [];
  const input = voiceInput(t, {capturing: (signal) => captures.push(signal)});
  const read = t.mock.method(globalThis, "fetch", () => Response.json({ ready: true }));
  await input.connect();
  const start = t.mock.method(VoiceRecorder.prototype, "start", async () => {
    assert.equal(captures.at(-1).aborted, false);
  });
  t.mock.method(VoiceRecorder.prototype, "stop", async () => new Blob(["sample"]));
  const reply = Promise.withResolvers();
  read.mock.mockImplementationOnce(() => {
    assert.equal(captures[0].aborted, true);
    return reply.promise;
  });
  await input.start(() => {});
  const finishing = input.finish();
  reply.resolve(Response.json({text:"ok"}));
  await finishing;
  assert.equal(captures[0].aborted, true);
  await input.start(assert.fail);
  input.cancel();
  assert.equal(captures[1].aborted,true);
  start.mock.mockImplementationOnce(async () => { throw new Error("refused"); });
  await input.start(assert.fail);
  assert.equal(captures[2].aborted,true);
  await input.start(assert.fail);
  input.disconnect();
  assert.equal(captures[3].aborted,true);
});

test("late permission and level notifications belong only to the recorder that requested them", async (t) => {
  const levels = [];
  const input = voiceInput(t, { levelChanged: (level) => levels.push(level) });
  const read = t.mock.method(globalThis, "fetch", () => Response.json({ ready: true }));
  await input.connect();
  const permission = Promise.withResolvers();
  const start = t.mock.method(VoiceRecorder.prototype, "start", async () => {});
  start.mock.mockImplementationOnce(() => permission.promise);
  const cancel = t.mock.method(VoiceRecorder.prototype, "cancel", async () => {});

  const first = input.start(assert.fail);
  const oldRecorder = start.mock.calls[0].this;
  assert.equal(input.snapshot.phase, "requesting");

  window.dispatchEvent(new Event("caffold:voice-settings-changed"));
  await input.start(assert.fail);
  assert.equal(read.mock.callCount(), 1);
  assert.equal(start.mock.callCount(), 1);

  input.cancel();
  assert.equal(input.snapshot.phase, "idle");
  assert.equal(cancel.mock.calls[0].this, oldRecorder);

  await input.start(assert.fail);
  const newRecorder = start.mock.calls[1].this;

  oldRecorder.onLevel(0.9);
  oldRecorder.onElapsed(12);
  oldRecorder.onLimit();
  permission.resolve();
  await first;
  assert.equal(cancel.mock.calls.at(-1).this, oldRecorder);
  assert.equal(input.snapshot.phase, "recording");
  assert.equal(input.snapshot.elapsedSeconds, 0);
  assert.deepEqual(levels, []);

  newRecorder.onLevel(0.4);
  newRecorder.onElapsed(1);
  assert.deepEqual(levels, [0.4]);
  assert.equal(input.snapshot.elapsedSeconds, 1);
});

test("cancelling while the WAV is being prepared starts no transcription", async (t) => {
  const input = voiceInput(t);
  const fetch = t.mock.method(globalThis, "fetch", () => Response.json({ ready: true }));
  await input.connect();
  t.mock.method(VoiceRecorder.prototype, "start", async () => {});
  await input.start(assert.fail);

  const wav = Promise.withResolvers();
  const stop = t.mock.method(VoiceRecorder.prototype, "stop", () => wav.promise);
  const finishing = input.finish(assert.fail);
  assert.equal(input.snapshot.phase, "transcribing");

  await input.finish(assert.fail);
  assert.equal(stop.mock.callCount(), 1);

  input.cancel();
  wav.resolve(new Blob(["discarded"]));
  await finishing;
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(input.snapshot.phase, "idle");
});

test("a transcript delivered after disconnection cannot insert or send into the next recording", async (t) => {
  const input = voiceInput(t);
  const sent = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", () => Response.json({ ready: true }));
  await input.connect();
  t.mock.method(VoiceRecorder.prototype, "start", async () => {});
  t.mock.method(VoiceRecorder.prototype, "stop", async () => new Blob(["voice"]));
  await input.start(assert.fail);

  fetch.mock.mockImplementationOnce((_url, options) => {
    sent.resolve(options.signal);
    return answer.promise;
  });
  const oldFinish = input.finish(assert.fail);
  const signal = await sent.promise;

  input.disconnect();
  assert.equal(signal.aborted, true);

  await input.connect();
  const actions = [];
  await input.start((text) => actions.push(text));
  answer.resolve(Response.json({ text: "old recording" }));
  await oldFinish;
  assert.equal(input.snapshot.phase, "recording");
  assert.deepEqual(actions, []);

  fetch.mock.mockImplementationOnce(() => Response.json({ text: "  current recording " }));
  await input.finish(() => actions.push(input.snapshot.phase));
  assert.deepEqual(actions, ["current recording", "idle"]);
});

function voiceInput(t, host = {}) {
  const previous = globalThis.window;
  globalThis.window = Object.assign(new EventTarget(), {
    location: { origin: "http://localhost" },
    isSecureContext: true,
    AudioContext: class {},
    AudioWorkletNode: class {},
  });
  t.mock.getter(globalThis, "navigator", () => ({ mediaDevices: { getUserMedia() {} } }));
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  return new VoiceInput({ capturing() {}, changed() {}, elapsedChanged() {}, levelChanged() {}, ...host });
}
