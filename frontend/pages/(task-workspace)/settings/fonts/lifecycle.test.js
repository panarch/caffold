import assert from "node:assert/strict";
import test from "node:test";

import { applyDisplayLocale } from "#app/localization.js";
import { FontSettingsLifecycle } from "./lifecycle.js";

function preset(overrides = {}) {
  return {
    id: "jetbrains-mono",
    name: "JetBrains Mono",
    role: "code",
    nerdFont: false,
    source: "JetBrains/JetBrainsMono v2.304",
    downloadBytes: 191_151,
    bytes: 186_752,
    state: "absent",
    ...overrides,
  };
}

function upload(overrides = {}) {
  return {
    id: "upload-6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f",
    name: "Berkeley Mono",
    roles: ["code"],
    variable: false,
    missing: null,
    bytes: 131_072,
    ...overrides,
  };
}

function fonts({ presets = [preset()], uploads = [] } = {}) {
  return { presets, uploads };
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
  for (let turn = 0; turn < 6; turn += 1) {
    await Promise.resolve();
  }
}

function file(name) {
  return { name };
}

function lifecycleWith(requests) {
  const snapshots = [];
  const scheduled = [];
  const cancelled = [];
  const lifecycle = new FontSettingsLifecycle({
    load: async () => fonts(),
    download: async () => fonts(),
    removePreset: async () => fonts(),
    upload: async () => ({ font: upload(), fonts: fonts({ uploads: [upload()] }) }),
    removeUpload: async () => fonts(),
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

test("accepts only the font list the host publishes", async () => {
  for (const invalid of [
    null,
    { presets: [] },
    fonts({ presets: [preset({ role: "body" })] }),
    fonts({ presets: [preset({ state: "queued" })] }),
    fonts({ presets: [preset({ bytes: "186 KB" })] }),
    fonts({ uploads: [upload({ roles: ["title"] })] }),
    fonts({ uploads: [upload({ missing: "italic" })] }),
  ]) {
    const { lifecycle, snapshots } = lifecycleWith({ load: async () => invalid });
    lifecycle.activate();
    await settle();
    assert.equal(snapshots.at(-1).fonts, null);
    assert.equal(snapshots.at(-1).retry, true);
    assert.equal(snapshots.at(-1).message, "Caffold returned an invalid font list.");
    lifecycle.deactivate();
  }
});

test("loads once active and ignores a load that finishes after deactivation", async () => {
  const firstLoad = deferred();
  const loads = [firstLoad.promise, Promise.resolve(fonts({ uploads: [upload()] }))];
  const { lifecycle, snapshots } = lifecycleWith({ load: () => loads.shift() });

  lifecycle.activate();
  assert.deepEqual(snapshots.at(-1), {
    fonts: null,
    fresh: false,
    busy: true,
    uploading: false,
    retry: false,
    message: "",
    rejected: [],
  });

  lifecycle.deactivate();
  firstLoad.resolve(fonts());
  await settle();
  assert.equal(snapshots.at(-1).fonts, null);

  lifecycle.activate();
  await settle();
  assert.equal(snapshots.at(-1).fonts.uploads[0].name, "Berkeley Mono");
  assert.equal(snapshots.at(-1).fonts.presets[0].received, 0);
  assert.equal(snapshots.at(-1).fonts.presets[0].error, "");
  assert.equal(snapshots.at(-1).busy, false);
  lifecycle.deactivate();
});

test("an already visible invalid font list error follows the display language", async (t) => {
  const { lifecycle } = lifecycleWith({ load: async () => null });
  lifecycle.activate();
  await settle();
  const failed = lifecycle.snapshot;
  assert.equal(failed.message, "Caffold returned an invalid font list.");

  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.equal(failed.message, "Caffold가 잘못된 글꼴 목록을 반환했습니다.");
});

test("a failed load is retryable and allows no change", async () => {
  const loads = [
    Promise.reject(Object.assign(new Error("Caffold is unreachable."), { status: 0 })),
    Promise.resolve(fonts()),
  ];
  const { lifecycle, snapshots } = lifecycleWith({ load: () => loads.shift() });

  lifecycle.activate();
  await settle();
  assert.equal(snapshots.at(-1).retry, true);
  assert.equal(snapshots.at(-1).message, "Caffold is unreachable.");
  assert.equal(await lifecycle.download("jetbrains-mono"), false);
  assert.equal(await lifecycle.upload([file("Font.ttf")]), false);

  await lifecycle.refresh();
  assert.equal(snapshots.at(-1).fresh, true);
  assert.equal(snapshots.at(-1).retry, false);
  lifecycle.deactivate();
});

test("polls while a preset downloads and stops when the host says it ended", async () => {
  const downloading = fonts({
    presets: [preset({ state: "downloading", received: 40_000 })],
  });
  const loads = [fonts(), downloading, fonts({ presets: [preset({ state: "present" })] })];
  const { lifecycle, snapshots, scheduled, cancelled } = lifecycleWith({
    load: async () => loads.shift(),
    download: async () => downloading,
  });

  lifecycle.activate();
  await settle();
  assert.equal(scheduled.length, 0);

  assert.equal(await lifecycle.download("jetbrains-mono"), true);
  assert.equal(snapshots.at(-1).fonts.presets[0].received, 40_000);
  assert.equal(scheduled.length, 1);

  scheduled.shift()();
  await settle();
  assert.equal(snapshots.at(-1).fonts.presets[0].state, "downloading");
  assert.equal(scheduled.length, 1);

  scheduled.shift()();
  await settle();
  assert.equal(snapshots.at(-1).fonts.presets[0].state, "present");
  assert.equal(scheduled.length, 0);
  assert.deepEqual(cancelled, []);
  lifecycle.deactivate();
});

test("a poll that loses the host keeps polling and clears the failure once it answers", async () => {
  const downloading = fonts({ presets: [preset({ state: "downloading" })] });
  const loads = [
    Promise.resolve(downloading),
    Promise.reject(new Error("Failed to fetch")),
    Promise.resolve(downloading),
  ];
  const { lifecycle, snapshots, scheduled } = lifecycleWith({ load: () => loads.shift() });

  lifecycle.activate();
  await settle();
  scheduled.shift()();
  await settle();
  assert.equal(snapshots.at(-1).message, "Failed to fetch");
  assert.equal(snapshots.at(-1).fresh, false);
  assert.equal(await lifecycle.download("jetbrains-mono"), false);
  assert.equal(scheduled.length, 1);

  scheduled.shift()();
  await settle();
  assert.equal(snapshots.at(-1).message, "");
  assert.equal(snapshots.at(-1).fresh, true);
  assert.equal(lifecycle.phase, "polling");
  lifecycle.deactivate();
});

test("opening the page during a download polls at once, and leaving stops it", async () => {
  const { lifecycle, snapshots, scheduled, cancelled } = lifecycleWith({
    load: async () => fonts({ presets: [preset({ state: "downloading" })] }),
  });

  lifecycle.activate();
  await settle();
  assert.equal(lifecycle.phase, "polling");
  assert.equal(snapshots.at(-1).busy, false);
  assert.equal(scheduled.length, 1);

  lifecycle.deactivate();
  assert.equal(lifecycle.phase, "inactive");
  assert.deepEqual(cancelled, [1]);
});

test("cancelling a download drops the poll it replaces", async () => {
  const { lifecycle, snapshots, scheduled, cancelled } = lifecycleWith({
    download: async () => fonts({ presets: [preset({ state: "downloading" })] }),
    removePreset: async () => fonts(),
  });

  lifecycle.activate();
  await settle();
  await lifecycle.download("jetbrains-mono");

  const staleLoad = scheduled.shift();
  assert.equal(await lifecycle.removePreset("jetbrains-mono"), true);
  assert.deepEqual(cancelled, [1]);
  staleLoad();
  await settle();
  assert.equal(snapshots.at(-1).fonts.presets[0].state, "absent");
  assert.equal(scheduled.length, 0);
  lifecycle.deactivate();
});

test("uploads each file in turn, listing the ones the host refused", async () => {
  const sent = [];
  const { lifecycle, snapshots } = lifecycleWith({
    upload: async (chosen) => {
      sent.push(chosen.name);
      if (chosen.name === "Italic.ttf") {
        throw Object.assign(new Error("Italic fonts are not used."), { status: 422 });
      }
      return { font: upload(), fonts: fonts({ uploads: [upload({ missing: "bold" })] }) };
    },
  });

  lifecycle.activate();
  await settle();
  const uploading = lifecycle.upload([file("Regular.ttf"), file("Italic.ttf"), file("Bold.otf")]);
  assert.equal(snapshots.at(-1).uploading, true);
  assert.equal(snapshots.at(-1).busy, true);
  assert.equal(await uploading, false);
  assert.deepEqual(sent, ["Regular.ttf", "Italic.ttf", "Bold.otf"]);
  assert.deepEqual(snapshots.at(-1).rejected, [
    { name: "Italic.ttf", reason: "Italic fonts are not used." },
  ]);
  assert.equal(snapshots.at(-1).uploading, false);
  assert.equal(snapshots.at(-1).fresh, true);
  assert.equal(snapshots.at(-1).fonts.uploads[0].missing, "bold");

  assert.equal(await lifecycle.upload([file("Bold.otf")]), true);
  assert.deepEqual(snapshots.at(-1).rejected, []);
  lifecycle.deactivate();
});

test("losing the host stops the remaining uploads and asks to retry", async () => {
  const sent = [];
  const { lifecycle, snapshots } = lifecycleWith({
    upload: async (chosen) => {
      sent.push(chosen.name);
      throw new Error("Failed to fetch");
    },
  });

  lifecycle.activate();
  await settle();
  assert.equal(await lifecycle.upload([file("Regular.ttf"), file("Bold.otf")]), false);
  assert.deepEqual(sent, ["Regular.ttf"]);
  assert.equal(snapshots.at(-1).message, "Failed to fetch");
  assert.equal(snapshots.at(-1).retry, true);
  assert.deepEqual(snapshots.at(-1).rejected, []);
  lifecycle.deactivate();
});

test("a host rejection keeps the page current while a transport failure asks to retry", async () => {
  const { lifecycle, snapshots } = lifecycleWith({
    download: async () => {
      throw Object.assign(new Error("That font is not on this host."), { status: 404 });
    },
    removeUpload: async () => {
      throw new Error("Failed to fetch");
    },
  });

  lifecycle.activate();
  await settle();
  assert.equal(await lifecycle.download("intel-one-mono"), false);
  assert.equal(snapshots.at(-1).fresh, true);
  assert.equal(snapshots.at(-1).message, "That font is not on this host.");

  assert.equal(await lifecycle.removeUpload(upload().id), false);
  assert.equal(snapshots.at(-1).fresh, false);
  assert.equal(snapshots.at(-1).retry, true);
  lifecycle.deactivate();
});

test("refuses a second change while one is in flight and ignores it after deactivation", async () => {
  const pending = deferred();
  const requested = [];
  const { lifecycle, snapshots } = lifecycleWith({
    download: (id) => {
      requested.push(["download", id]);
      return pending.promise;
    },
    removeUpload: async (id) => {
      requested.push(["remove", id]);
      return fonts();
    },
  });

  lifecycle.activate();
  await settle();
  const downloading = lifecycle.download("jetbrains-mono");
  assert.equal(await lifecycle.removeUpload(upload().id), false);
  assert.equal(await lifecycle.upload([file("Regular.ttf")]), false);

  lifecycle.deactivate();
  pending.resolve(fonts({ presets: [preset({ state: "downloading" })] }));

  assert.equal(await downloading, false);
  assert.deepEqual(requested, [["download", "jetbrains-mono"]]);
  assert.equal(snapshots.at(-1).fonts.presets[0].state, "absent");
});

test("rejects a transition outside the declared graph", () => {
  const { lifecycle } = lifecycleWith({});
  assert.throws(() => lifecycle.transition("polling"), /inactive -> polling/);
});
