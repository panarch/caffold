import assert from "node:assert/strict";
import test from "node:test";

import { VoiceSettingsLifecycle, voiceReadinessKey } from "./lifecycle.js";

function settings({
  selected = "whisper",
  whisper = {},
  openai = {},
  gemini = {},
  grok = {},
  keywords = [],
} = {}) {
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
    openai: { model: "gpt-transcribe", keyConfigured: false, ...openai },
    gemini: { model: "gemini-transcribe-1", keyConfigured: false, ...gemini },
    grok: { model: "grok-voice-transcribe-2.0", keyConfigured: false, ...grok },
    keywords,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function settle() {
  for (let turn = 0; turn < 4; turn += 1) {
    await Promise.resolve();
  }
}

function lifecycleWith(requests) {
  const snapshots = [];
  const scheduled = [];
  const cancelled = [];
  const lifecycle = new VoiceSettingsLifecycle({
    load: async () => settings(),
    select: async () => settings(),
    startDownload: async () => settings(),
    removeModel: async () => settings(),
    storeKey: async () => settings(),
    removeKey: async () => settings(),
    saveKeywords: async () => settings(),
    ...requests,
    onChange: (snapshot) => snapshots.push(snapshot),
    schedule: (callback) => {
      scheduled.push(callback);
      return scheduled.length;
    },
    cancel: (timer) => cancelled.push(timer),
  });
  return { lifecycle, snapshots, scheduled, cancelled };
}

test("accepts only the settings shape the server publishes", async () => {
  for (const invalid of [
    null,
    { ...settings(), selected: "parakeet" },
    { ...settings(), whisper: { ...settings().whisper, installed: "yes" } },
    { ...settings(), whisper: { ...settings().whisper, downloadError: 5 } },
    { ...settings(), whisper: { ...settings().whisper, bytes: undefined } },
    { ...settings(), openai: undefined },
    { ...settings(), gemini: { keyConfigured: false } },
    { ...settings(), grok: undefined },
    { ...settings(), keywords: undefined },
    { ...settings(), keywords: ["Caffold", 5] },
  ]) {
    const { lifecycle, snapshots } = lifecycleWith({ load: async () => invalid });
    lifecycle.activate();
    await settle();
    assert.equal(snapshots.at(-1).settings, null);
    assert.equal(snapshots.at(-1).retry, true);
    assert.equal(snapshots.at(-1).message, "Caffold returned invalid voice settings.");
    lifecycle.deactivate();
  }

  const { lifecycle, snapshots } = lifecycleWith({
    load: async () => ({ ...settings(), unexpected: "dropped" }),
  });
  lifecycle.activate();
  await settle();
  assert.deepEqual(snapshots.at(-1).settings, settings());
  lifecycle.deactivate();
});

test("changes the readiness key only with what decides Composer readiness", () => {
  const base = voiceReadinessKey(settings());
  assert.equal(
    voiceReadinessKey(settings({ whisper: { downloading: true, downloadError: "failed" } })),
    base,
  );
  assert.equal(voiceReadinessKey(settings({ keywords: ["Caffold"] })), base);
  for (const changed of [
    settings({ selected: "openai" }),
    settings({ whisper: { installed: true } }),
    settings({ openai: { keyConfigured: true } }),
    settings({ gemini: { keyConfigured: true } }),
    settings({ selected: "grok" }),
    settings({ grok: { keyConfigured: true } }),
  ]) {
    assert.notEqual(voiceReadinessKey(changed), base);
  }
});

test("loads once active and ignores a load that finishes after deactivation", async () => {
  const firstLoad = deferred();
  const loads = [firstLoad.promise, Promise.resolve(settings({ openai: { keyConfigured: true } }))];
  const { lifecycle, snapshots } = lifecycleWith({ load: () => loads.shift() });

  lifecycle.activate();
  assert.deepEqual(snapshots.at(-1), {
    settings: null,
    fresh: false,
    busy: true,
    retry: false,
    message: "",
    keywordsMessage: "",
    keyMessage: "",
  });

  lifecycle.deactivate();
  firstLoad.resolve(settings());
  await settle();
  assert.equal(snapshots.at(-1).settings, null);

  lifecycle.activate();
  await settle();
  assert.equal(snapshots.at(-1).settings.openai.keyConfigured, true);
  assert.equal(snapshots.at(-1).busy, false);
  assert.equal(snapshots.at(-1).fresh, true);
  lifecycle.deactivate();
});

test("a failed load is retryable and invents no settings", async () => {
  const loads = [
    Promise.reject(Object.assign(new Error("Caffold is unreachable."), { status: 0 })),
    Promise.resolve(settings()),
  ];
  const { lifecycle, snapshots } = lifecycleWith({ load: () => loads.shift() });

  lifecycle.activate();
  await settle();
  assert.deepEqual(snapshots.at(-1), {
    settings: null,
    fresh: false,
    busy: false,
    retry: true,
    message: "Caffold is unreachable.",
    keywordsMessage: "",
    keyMessage: "",
  });
  assert.equal(await lifecycle.storeKey("openai", "sk-test"), false);

  await lifecycle.refresh();
  assert.equal(snapshots.at(-1).fresh, true);
  assert.equal(snapshots.at(-1).retry, false);
  assert.equal(snapshots.at(-1).message, "");
  lifecycle.deactivate();
});

test("polls while the Whisper download runs and stops when the server says it ended", async () => {
  const loads = [
    settings({ whisper: { downloading: true } }),
    settings({ whisper: { downloading: true } }),
    settings({ whisper: { installed: true } }),
  ];
  const { lifecycle, snapshots, scheduled } = lifecycleWith({
    load: async () => loads.shift(),
  });

  lifecycle.activate();
  await settle();
  assert.equal(snapshots.at(-1).settings.whisper.downloading, true);
  assert.equal(snapshots.at(-1).busy, false);
  assert.equal(scheduled.length, 1);

  scheduled.shift()();
  await settle();
  assert.equal(snapshots.at(-1).settings.whisper.downloading, true);
  assert.equal(scheduled.length, 1);

  scheduled.shift()();
  await settle();
  assert.equal(snapshots.at(-1).settings.whisper.installed, true);
  assert.equal(scheduled.length, 0);
  lifecycle.deactivate();
});

test("a failed poll keeps polling until the server answers again", async () => {
  const loads = [
    Promise.resolve(settings({ whisper: { downloading: true } })),
    Promise.reject(new Error("Voice settings could not be read.")),
    Promise.resolve(settings({ whisper: { downloading: true } })),
  ];
  const { lifecycle, snapshots, scheduled } = lifecycleWith({ load: () => loads.shift() });

  lifecycle.activate();
  await settle();
  scheduled.shift()();
  await settle();
  assert.equal(snapshots.at(-1).fresh, false);
  assert.equal(snapshots.at(-1).retry, false);
  assert.equal(snapshots.at(-1).message, "Voice settings could not be read.");
  assert.equal(scheduled.length, 1);

  scheduled.shift()();
  await settle();
  assert.equal(snapshots.at(-1).fresh, true);

  lifecycle.deactivate();
  assert.equal(scheduled.length, 1);
  scheduled.shift()();
  await settle();
  assert.equal(snapshots.at(-1).fresh, true);
});

test("starts and cancels a download while dropping the poll it replaces", async () => {
  const { lifecycle, snapshots, scheduled, cancelled } = lifecycleWith({
    startDownload: async () => settings({ whisper: { downloading: true } }),
    removeModel: async () => settings(),
  });

  lifecycle.activate();
  await settle();
  assert.equal(await lifecycle.startDownload(), true);
  assert.equal(snapshots.at(-1).settings.whisper.downloading, true);
  assert.equal(scheduled.length, 1);

  const staleLoad = scheduled.shift();
  const cancelling = lifecycle.removeModel();
  assert.deepEqual(cancelled, [1]);
  assert.equal(snapshots.at(-1).busy, true);
  assert.equal(await cancelling, true);
  staleLoad();
  await settle();
  assert.equal(snapshots.at(-1).settings.whisper.downloading, false);
  assert.equal(scheduled.length, 0);
  lifecycle.deactivate();
});

test("a server rejection keeps the page current while a transport failure asks to retry", async () => {
  const answers = [
    async () => {
      throw Object.assign(new Error("Choose a voice provider."), { status: 400 });
    },
    async () => {
      throw new Error("Failed to fetch");
    },
  ];
  const { lifecycle, snapshots } = lifecycleWith({
    select: () => answers.shift()(),
  });

  lifecycle.activate();
  await settle();
  assert.equal(await lifecycle.selectProvider("gemini"), false);
  assert.equal(snapshots.at(-1).fresh, true);
  assert.equal(snapshots.at(-1).message, "Choose a voice provider.");

  assert.equal(await lifecycle.selectProvider("gemini"), false);
  assert.equal(snapshots.at(-1).fresh, false);
  assert.equal(snapshots.at(-1).retry, true);
  assert.equal(snapshots.at(-1).settings.selected, "whisper");
  lifecycle.deactivate();
});

test("a refused key is the key dialog's to say, until it closes", async () => {
  const { lifecycle, snapshots } = lifecycleWith({
    storeKey: async () => {
      throw Object.assign(new Error("Enter an API key."), { status: 400 });
    },
  });

  lifecycle.activate();
  await settle();
  assert.equal(await lifecycle.storeKey("openai", " "), false);
  assert.equal(snapshots.at(-1).fresh, true);
  assert.equal(snapshots.at(-1).keyMessage, "Enter an API key.");
  assert.equal(snapshots.at(-1).message, "");

  lifecycle.dismissKeyFailure();
  assert.equal(snapshots.at(-1).keyMessage, "");
  assert.equal(snapshots.at(-1).message, "");
  lifecycle.deactivate();
});

test("a key that never reached the server can be sent again, and leaves the page asking to retry", async () => {
  const answers = [
    async () => {
      throw new Error("Failed to fetch");
    },
    async () => {
      throw new Error("Failed to fetch");
    },
    async () => settings({ openai: { keyConfigured: true } }),
  ];
  const { lifecycle, snapshots } = lifecycleWith({
    storeKey: () => answers.shift()(),
  });

  lifecycle.activate();
  await settle();
  assert.equal(await lifecycle.storeKey("openai", "sk-test"), false);
  assert.equal(snapshots.at(-1).keyMessage, "Failed to fetch");
  lifecycle.dismissKeyFailure();
  assert.equal(snapshots.at(-1).keyMessage, "");
  assert.equal(snapshots.at(-1).message, "Failed to fetch");
  assert.equal(snapshots.at(-1).retry, true);
  assert.equal(await lifecycle.selectProvider("openai"), false, "every other change waits");

  assert.equal(await lifecycle.storeKey("openai", "sk-test"), false);
  assert.equal(await lifecycle.storeKey("openai", "sk-test"), true);
  assert.equal(snapshots.at(-1).fresh, true);
  assert.equal(snapshots.at(-1).keyMessage, "");
  assert.equal(snapshots.at(-1).settings.openai.keyConfigured, true);
  lifecycle.deactivate();
});

test("a download being polled leaves a refused key's reason in its dialog", async () => {
  const downloading = settings({ whisper: { downloading: true } });
  const { lifecycle, snapshots, scheduled } = lifecycleWith({
    load: async () => downloading,
    storeKey: async () => {
      throw Object.assign(new Error("Enter an API key."), { status: 400 });
    },
  });

  lifecycle.activate();
  await settle();
  assert.equal(await lifecycle.storeKey("openai", " "), false);
  scheduled.at(-1)();
  await settle();
  assert.equal(snapshots.at(-1).keyMessage, "Enter an API key.");
  lifecycle.deactivate();
});

test("sends keyword lines as written and shows the list the server kept or why it refused", async () => {
  const sent = [];
  const answers = [
    async () => settings({ keywords: ["Caffold", "GlueSQL"] }),
    async () => {
      throw Object.assign(new Error('Keywords cannot contain <, >, or a line break: "<b>".'), {
        status: 400,
      });
    },
  ];
  const { lifecycle, snapshots } = lifecycleWith({
    saveKeywords: (lines) => {
      sent.push(lines);
      return answers.shift()();
    },
  });

  lifecycle.activate();
  await settle();
  assert.equal(await lifecycle.saveKeywords(["  Caffold ", "", "GlueSQL", "Caffold"]), true);
  assert.deepEqual(sent, [["  Caffold ", "", "GlueSQL", "Caffold"]]);
  assert.deepEqual(snapshots.at(-1).settings.keywords, ["Caffold", "GlueSQL"]);

  assert.equal(await lifecycle.saveKeywords(["<b>"]), false);
  assert.equal(snapshots.at(-1).fresh, true);
  assert.equal(
    snapshots.at(-1).keywordsMessage,
    'Keywords cannot contain <, >, or a line break: "<b>".',
  );
  assert.equal(snapshots.at(-1).message, "");
  assert.deepEqual(snapshots.at(-1).settings.keywords, ["Caffold", "GlueSQL"]);
  lifecycle.deactivate();
});

test("a keyword list that never reached the server is the page's failure, and the next change clears a refusal", async () => {
  const answers = [
    async () => {
      throw Object.assign(new Error('Keywords cannot contain <, >, or a line break: "<b>".'), {
        status: 400,
      });
    },
    async () => {
      throw new Error("Failed to fetch");
    },
  ];
  const { lifecycle, snapshots } = lifecycleWith({
    saveKeywords: () => answers.shift()(),
  });

  lifecycle.activate();
  await settle();
  assert.equal(await lifecycle.saveKeywords(["<b>"]), false);
  assert.notEqual(snapshots.at(-1).keywordsMessage, "");

  const saving = lifecycle.saveKeywords(["Caffold"]);
  assert.equal(snapshots.at(-1).keywordsMessage, "");
  assert.equal(await saving, false);
  assert.equal(snapshots.at(-1).keywordsMessage, "");
  assert.equal(snapshots.at(-1).message, "Failed to fetch");
  assert.equal(snapshots.at(-1).retry, true);
  lifecycle.deactivate();
});

test("refuses a second change while one is in flight and ignores it after deactivation", async () => {
  const pending = deferred();
  const requested = [];
  const { lifecycle, snapshots } = lifecycleWith({
    storeKey: (provider) => {
      requested.push(["store", provider]);
      return pending.promise;
    },
    removeKey: async (provider) => {
      requested.push(["remove", provider]);
      return settings();
    },
  });

  lifecycle.activate();
  await settle();
  const storing = lifecycle.storeKey("openai", "sk-test");
  assert.equal(await lifecycle.removeKey("gemini"), false);

  lifecycle.deactivate();
  pending.resolve(settings({ openai: { keyConfigured: true } }));

  assert.equal(await storing, false);
  assert.deepEqual(requested, [["store", "openai"]]);
  assert.equal(snapshots.at(-1).settings.openai.keyConfigured, false);
});

test("rejects a transition outside the declared graph", () => {
  const { lifecycle } = lifecycleWith({});
  assert.throws(() => lifecycle.transition("polling"), /inactive -> polling/);
});
