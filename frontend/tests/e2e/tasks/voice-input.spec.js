import { expect, test } from "@playwright/test";
import { activateActionHint } from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import {
  installTaskApiFixture,
  taskDetailFixture,
} from "../support/task-api-fixture.js";
import { formDialog } from "../support/form-dialog.js";
import { providerRow, providerStatus } from "../support/provider-list.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import {
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  pasteImage,
} from "../support/task-fixtures.js";

test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  },
  permissions: ["microphone"],
});

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("records without focusing the prompt and inserts a host transcript at the saved selection", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installMicrophoneTone(page);
  const scenario = await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  let transcriptionRequests = 0;
  const firstTranscript = Promise.withResolvers();
  const secondTranscript = Promise.withResolvers();
  await page.route("**/api/voice/transcribe", async (route) => {
    transcriptionRequests += 1;
    const request = route.request();
    const wav = request.postDataBuffer();
    expect(request.headers()["content-type"]).toBe("audio/wav");
    expect(wav?.subarray(0, 4).toString()).toBe("RIFF");
    expect(wav?.subarray(8, 12).toString()).toBe("WAVE");
    expect(wav?.readUInt16LE(22)).toBe(1);
    expect(wav?.readUInt32LE(24)).toBe(16_000);
    expect(wav?.readUInt16LE(34)).toBe(16);
    await (transcriptionRequests === 1 ? firstTranscript : secondTranscript).promise;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        text:
          transcriptionRequests === 1 ? "로컬 음성 입력" : "두 번째 입력",
      }),
    });
  });

  await page.goto(`/tasks/new?cwd=${scenario.contextPath}`);
  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  const prompt = composer.locator('textarea[name="prompt"]');
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
  await prompt.fill("앞쪽 뒤쪽");
  await prompt.evaluate((textarea) => textarea.setSelectionRange(3, 5));
  const initialViewportHeight = await page.evaluate(() => window.innerHeight);

  const startVoice = composer.getByRole("button", {
    name: "Start voice input",
  });
  const idleActionLayout = await composer.evaluate((form) => {
    const voice = form.querySelector(".task-voice-button").getBoundingClientRect();
    const send = form.querySelector(".task-primary-action-button").getBoundingClientRect();
    return {
      voiceCenter: voice.left + voice.width / 2,
      sendCenter: send.left + send.width / 2,
    };
  });
  await startVoice.evaluate((button) => {
    const textarea = button
      .closest("form")
      .querySelector("textarea[name='prompt']");
    button.addEventListener(
      "pointerup",
      () => textarea.setSelectionRange(0, 0),
      { once: true },
    );
  });
  await startVoice.click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(composer.locator(".task-composer-voice-status")).toHaveCount(0);
  await expect(composer.getByRole("timer")).toHaveText("0:00");
  const meter = composer.locator("caffold-voice-level-meter");
  await expect(meter).toBeVisible();
  await expect(meter).toHaveAttribute("aria-hidden", "true");
  await expect(meter.locator(":scope > .task-voice-level-segment")).toHaveCount(16);
  await expect(prompt).not.toBeFocused();
  expect(await page.evaluate(() => window.innerHeight)).toBe(
    initialViewportHeight,
  );

  await expect(meter).toHaveAttribute("data-level", "0.000");
  const quietTransforms = await meter.locator(".task-voice-level-segment")
    .evaluateAll((segments) => segments.map((segment) => segment.style.transform));
  await page.evaluate(() => window.__setMicrophoneAmplitude(0.5));
  await expect.poll(async () => Number(await meter.getAttribute("data-level"))).toBeGreaterThan(0.6);
  const levelPresentation = await composer.evaluate((form) => {
    const levelMeter = form.querySelector("caffold-voice-level-meter");
    const textarea = form.querySelector("textarea[name='prompt']");
    const meterWidth = levelMeter.getBoundingClientRect().width;
    const speechTransforms = Array.from(levelMeter.shadowRoot.children, (segment) =>
      segment.style.transform,
    );
    levelMeter.reset();
    levelMeter.setLevel(0.25);
    levelMeter.setLevel(0.75);
    const historyScales = Array.from(levelMeter.shadowRoot.children, (segment) =>
      Number(segment.style.transform.match(/scaleY\(([^)]+)\)/)?.[1]),
    );
    const segmentStyle = getComputedStyle(levelMeter.shadowRoot.firstElementChild);
    const segmentHeight = Number(segmentStyle.height.replace("px", ""));
    const transformOriginY = Number(
      segmentStyle.transformOrigin.split(" ")[1].replace("px", ""),
    );
    return {
      meterWidth,
      stableMeter: levelMeter === form.querySelector("caffold-voice-level-meter"),
      stablePrompt: textarea === form.querySelector("textarea[name='prompt']"),
      speechTransforms,
      historyScales,
      segmentHeight,
      transformOriginY,
      transitionDuration: segmentStyle.transitionDuration,
      transitionProperty: segmentStyle.transitionProperty,
    };
  });
  expect(levelPresentation).toEqual(
    expect.objectContaining({
      stableMeter: true,
      stablePrompt: true,
      transitionDuration: "0.09s, 0.09s",
      transitionProperty: "transform, opacity",
    }),
  );
  expect(levelPresentation.meterWidth).toBeGreaterThan(0);
  expect(levelPresentation.speechTransforms).not.toEqual(quietTransforms);
  expect(levelPresentation.historyScales).toHaveLength(16);
  expect(levelPresentation.historyScales.at(-1)).toBeGreaterThan(
    levelPresentation.historyScales.at(-2),
  );
  expect(levelPresentation.historyScales.at(-2)).toBeGreaterThan(
    levelPresentation.historyScales[0],
  );
  expect(levelPresentation.transformOriginY).toBeCloseTo(
    levelPresentation.segmentHeight / 2,
    1,
  );

  await expect(composer.locator(".task-model-name")).toHaveCount(1);
  const toolLayout = await composer.evaluate((form) => {
    const modelName = form
      .querySelector("caffold-turn-options")
      .shadowRoot.querySelector("caffold-model-picker")
      .shadowRoot.querySelector(".task-model-name");
    const items = Array.from(
      form.querySelectorAll(".task-composer-tools > *"),
      (element) => element.getBoundingClientRect(),
    ).filter((rect) => rect.width > 0 && rect.height > 0);
    const actions = Array.from(
      form.querySelectorAll(
        ".task-composer-actions > caffold-context-usage, .task-composer-actions > [data-composer-region='actions'] > *",
      ),
      (element) => element.getBoundingClientRect(),
    ).filter((rect) => rect.width > 0 && rect.height > 0);
    const voice = form
      .querySelector(".task-voice-button")
      .getBoundingClientRect();
    const elapsedElement = form.querySelector(".task-voice-elapsed");
    const elapsed = elapsedElement.getBoundingClientRect();
    const elapsedStyle = getComputedStyle(elapsedElement);
    const elapsedTextRange = document.createRange();
    elapsedTextRange.selectNodeContents(elapsedElement);
    const elapsedText = elapsedTextRange.getBoundingClientRect();
    const meter = form
      .querySelector("caffold-voice-level-meter")
      .getBoundingClientRect();
    const cancel = form
      .querySelector(".task-voice-cancel-button")
      .getBoundingClientRect();
    const send = form.querySelector(".task-primary-action-button").getBoundingClientRect();
    return {
      modelNameClipped: modelName.scrollWidth > modelName.clientWidth + 1,
      overlaps: items.some(
        (item, index) =>
          index > 0 && item.left < items[index - 1].right - 0.5,
      ),
      actionOverlaps: actions.some(
        (item, index) =>
          index > 0 && item.left < actions[index - 1].right - 0.5,
      ),
      meterBeforeElapsed: meter.right <= elapsed.left + 0.5,
      meterToElapsedTextGap: elapsedText.left - meter.right,
      elapsedNumericVariant: elapsedStyle.fontVariantNumeric,
      elapsedTextAlign: elapsedStyle.textAlign,
      elapsedTextBoxEdge: elapsedStyle.textBoxEdge,
      elapsedTextBoxTrim: elapsedStyle.textBoxTrim,
      elapsedBeforeCancel: elapsed.right <= cancel.left + 0.5,
      meterWidth: meter.width,
      voiceCenter: voice.left + voice.width / 2,
      sendCenter: send.left + send.width / 2,
    };
  });
  await captureReviewScreenshot(page, testInfo, "tasks-voice-recording");
  expect(toolLayout).toEqual({
    modelNameClipped: false,
    overlaps: false,
    actionOverlaps: false,
    meterBeforeElapsed: true,
    meterToElapsedTextGap: expect.any(Number),
    elapsedNumericVariant: "lining-nums tabular-nums",
    elapsedTextAlign: "start",
    elapsedTextBoxEdge: "cap alphabetic",
    elapsedTextBoxTrim: "trim-both",
    elapsedBeforeCancel: true,
    meterWidth: levelPresentation.meterWidth,
    voiceCenter: idleActionLayout.voiceCenter,
    sendCenter: idleActionLayout.sendCenter,
  });
  expect(toolLayout.meterToElapsedTextGap).toBeGreaterThanOrEqual(5);
  expect(toolLayout.meterToElapsedTextGap).toBeLessThanOrEqual(7);

  await activateActionHint(page, /Stop recording$/);
  await expect(composer).toHaveAttribute("data-voice-state", "transcribing");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
  await expect(composer.locator(".task-composer-voice-status")).toHaveCount(0);
  firstTranscript.resolve();
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
  await expect(prompt).toHaveValue("앞쪽 로컬 음성 입력");
  await expect(prompt).not.toBeFocused();
  expect(transcriptionRequests).toBe(1);
  expect(scenario.createTaskRequests).toBe(0);

  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(composer.locator("caffold-voice-level-meter")).toBeVisible();
  await expect(composer.locator(".task-composer-voice-status")).toHaveCount(0);
  await expect(prompt).not.toBeFocused();
  await expect(composer.locator("caffold-voice-level-meter")).toHaveAttribute("data-level", /.+/);
  await composer.getByRole("button", { name: "Stop recording" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "transcribing");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
  await expect(composer.locator(".task-composer-voice-status")).toHaveCount(0);

  secondTranscript.resolve();
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(prompt).toHaveValue("앞쪽 로컬 음성 입력 두 번째 입력");
  await expect(prompt).not.toBeFocused();
  expect(transcriptionRequests).toBe(2);
  expect(scenario.createTaskRequests).toBe(0);
});

test("keeps live input feedback visible without transitions in reduced motion", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await installMicrophoneTone(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  await page.goto("/tasks/new?cwd=src");

  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  const meter = composer.locator("caffold-voice-level-meter");
  await page.evaluate(() => window.__setMicrophoneAmplitude(0.5));
  await expect.poll(async () => Number(await meter.getAttribute("data-level"))).toBeGreaterThan(0.6);
  await expect(meter.locator(".task-voice-level-segment").first()).toHaveCSS("transition-duration", "0s");
  await expect(meter).toBeVisible();

  await composer.getByRole("button", { name: "Cancel voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(meter).toBeHidden();
});

test("shows the level meter only after microphone permission resolves", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    const originalGetUserMedia =
      navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let releasePermission;
    const permissionGate = new Promise((resolve) => {
      releasePermission = resolve;
    });
    window.__releaseVoicePermission = () => releasePermission();
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async (...args) => {
        await permissionGate;
        return originalGetUserMedia(...args);
      },
    });
  });
  await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  await page.goto("/tasks/new?cwd=src");

  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "requesting");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();

  await page.evaluate(() => window.__releaseVoicePermission());
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(composer.locator("caffold-voice-level-meter")).toBeVisible();
  await composer.getByRole("button", { name: "Cancel voice input" }).click();
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
});

test("does not show a stale meter when microphone capture is unavailable", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "AudioWorkletNode", {
      configurable: true,
      value: undefined,
    });
  });
  await installTaskLoopFixture(page);
  await page.goto("/tasks/new?cwd=src");

  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  await expect(composer).toHaveAttribute("data-voice-state", "unavailable");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
});

test("shows the elapsed duration and automatically transcribes at the recording limit", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true, 1);
  let transcriptionRequests = 0;
  let markTranscriptionStarted;
  let releaseTranscription;
  const transcriptionStarted = new Promise((resolve) => {
    markTranscriptionStarted = resolve;
  });
  const transcriptionReleased = new Promise((resolve) => {
    releaseTranscription = resolve;
  });
  await page.route("**/api/voice/transcribe", async (route) => {
    transcriptionRequests += 1;
    markTranscriptionStarted();
    await transcriptionReleased;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ text: "제한 자동 전사" }),
    });
  });

  await page.goto("/tasks/new?cwd=src");
  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  const prompt = composer.locator('textarea[name="prompt"]');
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(composer.getByRole("timer")).toHaveText("0:00");

  await transcriptionStarted;
  await expect(composer).toHaveAttribute("data-voice-state", "transcribing");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
  await expect(composer.getByRole("timer")).toHaveText("0:01");
  await expect(composer.getByRole("timer")).toHaveClass(/is-limit/);
  await expect(composer.locator(".task-composer-voice-status")).toHaveCount(0);
  await expect(composer.locator(".task-voice-button.is-busy .task-voice-icon")).toHaveCSS("animation-name", "caffold-busy-spin");
  releaseTranscription();
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(prompt).toHaveValue("제한 자동 전사");
  expect(transcriptionRequests).toBe(1);
});

test("sends voice input that is not ready to Voice Input settings without downloading anything", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskLoopFixture(page);
  await mockVoiceStatus(page, false);
  let installRequests = 0;
  await page.route("**/api/voice/model/install", (route) => {
    installRequests += 1;
    return route.abort();
  });
  const dialogs = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.dismiss();
  });

  await page.goto("/tasks/new?cwd=src");
  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  await expect(composer).toHaveAttribute("data-voice-state", "notReady");
  await composer.getByRole("button", { name: "Set up voice input" }).click();

  await expect(page).toHaveURL(/\/settings\/voice$/);
  await expect(page.locator("caffold-settings-voice-page")).toBeVisible();
  expect(dialogs).toEqual([]);
  expect(installRequests).toBe(0);
});

test("returns to Voice Input settings when the provider rejects its setup during transcription", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  await page.route("**/api/voice/transcribe", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "voice_provider_not_ready",
          message: "OpenAI rejected the API key. Update it in Settings → Voice Input.",
        },
      }),
    }),
  );

  await page.goto("/tasks/new?cwd=src");
  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  const prompt = composer.locator('textarea[name="prompt"]');
  await prompt.fill("보존할 초안");
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(composer.locator("caffold-voice-level-meter")).toHaveAttribute("data-level", /.+/);
  await composer.getByRole("button", { name: "Stop recording" }).click();

  await expect(composer).toHaveAttribute("data-voice-state", "notReady");
  await expect(composer.getByRole("alert")).toContainText(
    "OpenAI rejected the API key.",
  );
  await expect(prompt).toHaveValue("보존할 초안");
  await composer.getByRole("button", { name: "Set up voice input" }).click();
  await expect(page).toHaveURL(/\/settings\/voice$/);
});

test("offers voice input again once Voice Input settings finish its setup", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskLoopFixture(page);
  const voice = { selected: "whisper", openaiKey: false };
  const settings = () => ({
    selected: voice.selected,
    whisper: {
      model: "large-v3-turbo",
      bytes: 1_624_555_275,
      installed: false,
      downloading: false,
      downloadError: null,
    },
    openai: { model: "gpt-transcribe", keyConfigured: voice.openaiKey },
    gemini: { model: "gemini-transcribe-1", keyConfigured: false },
    grok: { model: "grok-voice-transcribe-2.0", keyConfigured: false },
    keywords: [],
  });
  await page.route("**/api/voice/status", (route) =>
    route.fulfill({
      json: {
        provider: voice.selected,
        ready: voice.selected === "openai" && voice.openaiKey,
        maxRecordingSeconds: 300,
      },
    }),
  );
  await page.route("**/api/voice/settings", (route) =>
    route.fulfill({ json: settings() }),
  );
  await page.route("**/api/voice/provider", (route) => {
    voice.selected = route.request().postDataJSON().provider;
    return route.fulfill({ json: settings() });
  });
  await page.route("**/api/voice/keys/openai", (route) => {
    voice.openaiKey = route.request().method() === "PUT";
    return route.fulfill({ json: settings() });
  });

  await page.goto("/tasks/new?cwd=src");
  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  await composer.getByRole("button", { name: "Set up voice input" }).click();
  const voicePage = page.locator("caffold-settings-voice-page");
  const openaiChoice = voicePage.getByRole("radio", { name: /^OpenAI/ });
  await openaiChoice.click();
  await expect(openaiChoice).toBeChecked();
  await providerRow(voicePage, "openai").getByRole("button").click();
  const dialog = formDialog(page, { name: "OpenAI API key" });
  await dialog.getByLabel("API key", { exact: true }).fill("sk-e2e-voice");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(providerStatus(voicePage, "openai")).toHaveText("Key saved");

  // Opening Voice Input setup was one move, so Back returns to the composer.
  await page.goBack();
  await expect(page).toHaveURL(/\/tasks\/new/);
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(
    composer.getByRole("button", { name: "Start voice input" }),
  ).toBeEnabled();
});

test("finishes transcription before sending when Send is tapped during recording", { tag: "@server-changes" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  let releaseTranscription;
  let markTranscriptionStarted;
  const transcriptionGate = new Promise((resolve) => {
    releaseTranscription = resolve;
  });
  const transcriptionStarted = new Promise((resolve) => {
    markTranscriptionStarted = resolve;
  });
  await page.route("**/api/voice/transcribe", async (route) => {
    markTranscriptionStarted();
    await transcriptionGate;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ text: "바로 전송" }),
    });
  });

  await page.goto(`/tasks/new?cwd=${scenario.contextPath}`);
  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  const prompt = composer.locator('textarea[name="prompt"]');
  await composer.evaluate((form) => {
    window.__caffoldVoiceSubmissions = [];
    // Caught on its way down, before New Task's own listener on the Composer
    // starts a Task with it.
    form.getRootNode().host.getRootNode().host.addEventListener(
      "caffold:composer-submit",
      (event) => {
        event.stopPropagation();
        window.__caffoldVoiceSubmissions.push(event.detail);
      },
      { capture: true },
    );
  });
  await prompt.fill("기존 초안");
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(composer.locator("caffold-voice-level-meter")).toHaveAttribute("data-level", /.+/);

  const send = composer.getByRole("button", {
    name: "Finish voice input and send",
  });
  await expect(send).toBeEnabled();
  await send.click();
  await transcriptionStarted;
  await expect(composer).toHaveAttribute("data-voice-state", "transcribing");
  expect(
    await page.evaluate(() => window.__caffoldVoiceSubmissions),
  ).toHaveLength(0);

  releaseTranscription();
  await expect
    .poll(() => page.evaluate(() => window.__caffoldVoiceSubmissions))
    .toHaveLength(1);
  expect(
    await page.evaluate(() => window.__caffoldVoiceSubmissions[0].prompt),
  ).toBe("기존 초안 바로 전송");
  expect(scenario.createTaskRequests).toBe(0);
});

test("keeps recording Stop separate while voice steers an active turn", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await installTaskApiFixture(page);
  await mockVoiceStatus(page, true);
  const detail = taskDetailFixture({ running: true });
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  let submittedBody = null;
  await page.route("**/api/tasks/thread-1/prompts", (route) => {
    submittedBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-1",
        userMessageId: "message-voice-1",
        steered: true,
      },
    });
  });
  await page.route("**/api/voice/transcribe", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ text: "음성으로 이어서 작업해" }),
    }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const composer = page.locator(
    'caffold-task-detail:not([hidden]) form[data-task-form="follow-up"]',
  );
  const primaryAction = composer.locator(".task-primary-action-button");
  await expect(primaryAction).toHaveAttribute("data-primary-action", "stop");
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(composer.locator("caffold-voice-level-meter")).toHaveAttribute("data-level", /.+/);

  await expect(
    composer.getByRole("button", { name: "Stop recording" }),
  ).toBeEnabled();
  await expect(primaryAction).toHaveAttribute("data-primary-action", "send");
  await expect(primaryAction).toHaveAccessibleName(
    "Finish voice input and send",
  );
  await primaryAction.click();

  await expect.poll(() => submittedBody).not.toBeNull();
  expect(submittedBody).toMatchObject({
    prompt: "음성으로 이어서 작업해",
    activeTurnId: "turn-1",
  });
  await expect(primaryAction).toHaveAttribute("data-primary-action", "stop");
  await expect(primaryAction).toHaveAccessibleName("Stop current turn");
});

test("keeps the draft unsent when send-triggered transcription fails", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const scenario = await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  await page.route("**/api/voice/transcribe", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "voice_transcription_failed",
          message: "Caffold could not transcribe this recording.",
        },
      }),
    }),
  );

  await page.goto(`/tasks/new?cwd=${scenario.contextPath}`);
  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  const prompt = composer.locator('textarea[name="prompt"]');
  await composer.evaluate((form) => {
    window.__caffoldVoiceSubmissions = [];
    // Caught on its way down, before New Task's own listener on the Composer
    // starts a Task with it.
    form.getRootNode().host.getRootNode().host.addEventListener(
      "caffold:composer-submit",
      (event) => {
        event.stopPropagation();
        window.__caffoldVoiceSubmissions.push(event.detail);
      },
      { capture: true },
    );
  });
  await prompt.fill("보존할 초안");
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(composer.locator("caffold-voice-level-meter")).toHaveAttribute("data-level", /.+/);
  await composer
    .getByRole("button", { name: "Finish voice input and send" })
    .click();

  await expect(composer).toHaveAttribute("data-voice-state", "error");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
  await expect(prompt).toHaveValue("보존할 초안");
  expect(
    await page.evaluate(() => window.__caffoldVoiceSubmissions),
  ).toHaveLength(0);
  expect(scenario.createTaskRequests).toBe(0);
});

test("a keyboard retry after a failed transcription inserts into the edited draft", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  await page.route("**/api/voice/transcribe", (route) => route.fulfill({ json: { text: "second recording" } }));
  await page.route("**/api/voice/transcribe", (route) => route.fulfill({ json: { text: "" } }), { times: 1 });
  await page.goto("/tasks/new?cwd=src");
  const composer = page.locator('caffold-task-new form[data-task-form="create"]');
  const prompt = composer.getByRole("textbox");
  const start = composer.getByRole("button", { name: "Start voice input" });
  const stop = composer.getByRole("button", { name: "Stop recording" });
  const meter = composer.locator("caffold-voice-level-meter");

  await prompt.fill("Original draft");
  await start.click();
  await expect(meter).toHaveAttribute("data-level", /.+/);
  await stop.click();
  await expect(composer.getByRole("alert")).toHaveText("No speech was detected in the recording.");
  await expect(prompt).toHaveValue("Original draft");

  await prompt.fill("Edited draft");
  await start.press("Enter");
  await expect(meter).toHaveAttribute("data-level", /.+/);
  await stop.click();
  await expect(prompt).toHaveValue("Edited draft second recording");
});

test("keeps attached pictures and the Composer's buttons in place through voice input", { tag: "@server-changes" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  let releaseTranscription;
  const transcriptionReleased = new Promise((resolve) => {
    releaseTranscription = resolve;
  });
  await page.route("**/api/voice/transcribe", async (route) => {
    await transcriptionReleased;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ text: "사진 두 장 설명" }),
    });
  });

  await page.goto(`/tasks/new?cwd=${scenario.contextPath}`);
  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  const prompt = composer.locator('textarea[name="prompt"]');
  const pictures = composer.locator(".task-composer-attachment");
  await pasteImage(prompt, "first.png");
  await expect(pictures).toHaveCount(1);
  await pasteImage(prompt, "second.png");
  await expect(pictures).toHaveCount(2);

  // A node drawn again loses its mark.
  const marked = composer.locator("[data-test-shown-before]");
  await composer.evaluate((form) => {
    const strip = form.querySelector("caffold-composer-attachments").shadowRoot;
    for (const node of [
      ...strip.querySelectorAll(".task-composer-attachment img"),
      ...form.querySelectorAll(".task-voice-button, .task-primary-action-button"),
    ]) {
      node.dataset.testShownBefore = "";
    }
  });
  await expect(marked).toHaveCount(4);

  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(marked).toHaveCount(4);
  await expect(composer.locator("caffold-voice-level-meter")).toHaveAttribute("data-level", /.+/);
  await composer.getByRole("button", { name: "Stop recording" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "transcribing");
  await expect(marked).toHaveCount(4);

  releaseTranscription();
  await expect(prompt).toHaveValue("사진 두 장 설명");
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(marked).toHaveCount(4);
});

test("keeps the level meter through a Task update while recording and starts the next recording silent", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installMicrophoneTone(page);
  // The second recording waits for the test before the microphone opens.
  await page.addInitScript(() => {
    const originalGetUserMedia =
      navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let requests = 0;
    let releaseSecond;
    const secondGate = new Promise((resolve) => {
      releaseSecond = resolve;
    });
    window.__releaseSecondMicrophone = () => releaseSecond();
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async (...args) => {
        requests += 1;
        if (requests > 1) {
          await secondGate;
        }
        return originalGetUserMedia(...args);
      },
    });
  });
  await installTaskApiFixture(page);
  await mockVoiceStatus(page, true);
  const detail = taskDetailFixture({ running: true });
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const composer = page.locator(
    'caffold-task-detail:not([hidden]) form[data-task-form="follow-up"]',
  );
  const meter = composer.locator("caffold-voice-level-meter");
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(meter).toBeVisible();
  const flatBar = await meter.locator(".task-voice-level-segment").first()
    .evaluate((segment) => segment.style.transform);
  await page.evaluate(() => window.__setMicrophoneAmplitude(0.5));
  const liftedBars = () => meter.locator(".task-voice-level-segment").evaluateAll(
    (segments, flat) => segments.filter((segment) => segment.style.transform !== flat).length,
    flatBar,
  );
  await expect.poll(liftedBars).toBe(16);
  await meter.evaluate((element) => { element.dataset.testShownBefore = ""; });

  // The turn ends while recording, and the Composer takes the new Task state.
  await page.evaluate((finished) => {
    window.__caffoldTaskSse.source(finished.taskId).emit("task-sync", {
      taskId: finished.taskId,
      revision: finished.revision,
      detail: finished,
      reason: "canonical-sync",
    });
  }, { ...taskDetailFixture({ running: false }), revision: 2, eventRevision: 2 });
  await expect
    .poll(() =>
      composer.evaluate(
        (form) => form.getRootNode().host.context.turnActive,
      ),
    )
    .toBe(false);
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(meter).toHaveAttribute("data-test-shown-before", "");
  expect(await liftedBars()).toBe(16);

  await composer.getByRole("button", { name: "Cancel voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(meter).toBeHidden();
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "requesting");
  expect(await liftedBars()).toBe(0);
  await page.evaluate(() => window.__releaseSecondMicrophone());
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(meter).toBeVisible();
  await composer.getByRole("button", { name: "Cancel voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
});

test("leaves a voice error on screen as it is while the Composer is drawn again", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  await page.route("**/api/voice/transcribe", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "voice_transcription_failed",
          message: "Caffold couldn't transcribe this recording.",
        },
      }),
    }),
  );

  await page.goto(`/tasks/new?cwd=${scenario.contextPath}`);
  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(composer.locator("caffold-voice-level-meter")).toHaveAttribute("data-level", /.+/);
  await composer.getByRole("button", { name: "Stop recording" }).click();
  const alert = composer.getByRole("alert");
  await expect(alert).toHaveText("Caffold couldn't transcribe this recording.");
  // An alert put on screen again is read out again.
  await alert.evaluate((element) => {
    element.dataset.testShownBefore = "";
  });

  // Attaching a file draws the Composer again.
  await composer.locator("input[data-composer-file-input]").setInputFiles([
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") },
  ]);
  await expect(composer.locator(".task-composer-file")).toHaveCount(1);
  await expect(alert).toHaveAttribute("data-test-shown-before", "");
});

test("keeps a follow-up draft and releases microphone tracks when recording is cancelled", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    window.__caffoldStoppedVoiceTracks = 0;
    if (window.MediaStreamTrack) {
      const originalStop = MediaStreamTrack.prototype.stop;
      MediaStreamTrack.prototype.stop = function stop() {
        window.__caffoldStoppedVoiceTracks += 1;
        return originalStop.call(this);
      };
    }
  });
  const scenario = await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  let transcriptionRequests = 0;
  await page.route("**/api/voice/transcribe", (route) => {
    transcriptionRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ text: "unexpected" }),
    });
  });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}?cwd=${scenario.contextPath}`);

  const composer = page.locator(
    'caffold-task-detail:not([hidden]) form[data-task-form="follow-up"]',
  );
  const prompt = composer.locator('textarea[name="prompt"]');
  await prompt.fill("취소해도 남아야 하는 초안");
  await activateActionHint(page, /Start voice input$/);
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await activateActionHint(page, /Cancel voice input$/);

  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
  await expect(prompt).toHaveValue("취소해도 남아야 하는 초안");
  await expect
    .poll(() => page.evaluate(() => window.__caffoldStoppedVoiceTracks))
    .toBeGreaterThan(0);
  expect(transcriptionRequests).toBe(0);
  expect(scenario.followUpRequests).toBe(0);
});

test("reads voice status again when Voice Input settings change, but not while recording", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskLoopFixture(page);
  let status = null;
  await page.route("**/api/voice/status", (route) =>
    status
      ? route.fulfill({
          json: { provider: "whisper", maxRecordingSeconds: 300, ...status },
        })
      : route.fulfill({
          status: 500,
          json: {
            error: {
              code: "voice_settings_unavailable",
              message: "Caffold could not read its voice settings.",
            },
          },
        }),
  );
  const announceSettingsChange = () =>
    page.evaluate(() => {
      window.dispatchEvent(new CustomEvent("caffold:voice-settings-changed"));
    });

  await page.goto("/tasks/new?cwd=src");
  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  await expect(composer).toHaveAttribute("data-voice-state", "error");
  await expect(composer.getByRole("alert")).toContainText(
    "Caffold could not read its voice settings.",
  );
  await expect(
    composer.getByRole("button", { name: "Set up voice input" }),
  ).toBeEnabled();

  status = { ready: true };
  await announceSettingsChange();
  await expect(composer).toHaveAttribute("data-voice-state", "idle");

  status = { ready: false };
  await announceSettingsChange();
  await expect(composer).toHaveAttribute("data-voice-state", "notReady");

  status = { ready: true };
  await announceSettingsChange();
  await expect(composer).toHaveAttribute("data-voice-state", "idle");

  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  status = { ready: false };
  expect(
    await composer.evaluate((form) => {
      window.dispatchEvent(new CustomEvent("caffold:voice-settings-changed"));
      return form.dataset.voiceState;
    }),
  ).toBe("recording");
  await composer.getByRole("button", { name: "Cancel voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
});

test("cancels voice input while microphone permission is still pending", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    const originalGetUserMedia =
      navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let releasePermission;
    const permissionGate = new Promise((resolve) => {
      releasePermission = resolve;
    });
    window.__releaseVoicePermission = () => releasePermission();
    window.__caffoldStoppedVoiceTracks = 0;
    if (window.MediaStreamTrack) {
      const originalStop = MediaStreamTrack.prototype.stop;
      MediaStreamTrack.prototype.stop = function stop() {
        window.__caffoldStoppedVoiceTracks += 1;
        return originalStop.call(this);
      };
    }
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async (...args) => {
        await permissionGate;
        return originalGetUserMedia(...args);
      },
    });
  });
  await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  await page.goto("/tasks/new?cwd=src");

  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "requesting");
  await composer.getByRole("button", { name: "Cancel voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "idle");

  await page.evaluate(() => window.__releaseVoicePermission());
  await expect
    .poll(() => page.evaluate(() => window.__caffoldStoppedVoiceTracks))
    .toBeGreaterThan(0);
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
});

test("returns to idle and releases the microphone when the composer is moved while recording", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__caffoldStoppedVoiceTracks = 0;
    if (window.MediaStreamTrack) {
      const originalStop = MediaStreamTrack.prototype.stop;
      MediaStreamTrack.prototype.stop = function stop() {
        window.__caffoldStoppedVoiceTracks += 1;
        return originalStop.call(this);
      };
    }
  });
  await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  await page.goto("/tasks/new?cwd=src");

  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");

  await composer.evaluate((form) => {
    const host = form.getRootNode().host;
    const parent = host.parentNode;
    const next = host.nextSibling;
    host.remove();
    parent.insertBefore(host, next);
  });

  await expect
    .poll(() => page.evaluate(() => window.__caffoldStoppedVoiceTracks))
    .toBeGreaterThan(0);
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
  await expect(
    composer.getByRole("button", { name: "Start voice input" }),
  ).toBeEnabled();
});

test("reports microphone permission denial without changing the draft and records once access is allowed", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    const originalGetUserMedia =
      navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let denied = false;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async (...args) => {
        if (!denied) {
          denied = true;
          throw new DOMException("Permission denied", "NotAllowedError");
        }
        return originalGetUserMedia(...args);
      },
    });
  });
  await installTaskLoopFixture(page);
  await mockVoiceStatus(page, true);
  await page.goto("/tasks/new?cwd=src");

  const composer = page.locator(
    'caffold-task-new caffold-composer form[data-task-form="create"]',
  );
  const prompt = composer.locator('textarea[name="prompt"]');
  await prompt.fill("보존할 초안");
  await composer.getByRole("button", { name: "Start voice input" }).click();

  await expect(composer).toHaveAttribute("data-voice-state", "error");
  await expect(composer.locator("caffold-voice-level-meter")).toBeHidden();
  await expect(composer.getByRole("alert")).toContainText(
    "Microphone access was denied",
  );
  await expect(prompt).toHaveValue("보존할 초안");

  await composer.getByRole("button", { name: "Start voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "recording");
  await expect(composer.getByRole("alert")).toHaveCount(0);
  await composer.getByRole("button", { name: "Cancel voice input" }).click();
  await expect(composer).toHaveAttribute("data-voice-state", "idle");
  await expect(prompt).toHaveValue("보존할 초안");
});

// Feed a controllable tone into the recording's own Web Audio graph. The
// recorder still acquires its stream, runs its worklet and closes the context.
async function installMicrophoneTone(page) {
  await page.addInitScript(() => {
    const createSource = AudioContext.prototype.createMediaStreamSource;
    AudioContext.prototype.createMediaStreamSource = function () {
      const destination = this.createMediaStreamDestination();
      const amplitude = this.createGain();
      amplitude.gain.value = 0;
      const tone = this.createOscillator();
      tone.connect(amplitude).connect(destination);
      tone.start();
      window.__setMicrophoneAmplitude = (value) => { amplitude.gain.value = value; };
      return createSource.call(this, destination.stream);
    };
  });
}

async function mockVoiceStatus(page, ready, maxRecordingSeconds = 300) {
  await page.route("**/api/voice/status", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        provider: "whisper",
        ready,
        maxRecordingSeconds,
      }),
    }),
  );
}
