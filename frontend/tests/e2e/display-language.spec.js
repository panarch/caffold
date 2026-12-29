import { installAgentCatalog } from "./support/agent-catalog-fixture.js";
import { registerBrowser } from "../register-browser.mjs";
import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { selectPlaywrightServerPort } from "../playwright-server-port.mjs";
import { repositoryPath } from "../repository-paths.mjs";
import { installBrowserDefaults, installExternalModuleDefaults } from "./support/browser-defaults.js";
import { buttonLook } from "./support/button-look.js";
import { captureReviewScreenshot } from "./support/task-fixtures.js";

test("language options follow the Files settings insets with centered radios", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installBrowserDefaults(page);
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "de" },
  }));

  const readLayout = (section) => section.evaluate((element) => {
    const scroll = getComputedStyle(element.parentElement);
    const options = element.querySelector(":scope > fieldset");
    const label = getComputedStyle(options.querySelector("label"));
    const { x, width } = element.getBoundingClientRect();
    return { x, width, padding: scroll.padding, gap: getComputedStyle(options).rowGap,
      rowPadding: label.padding, labelGap: label.columnGap };
  });

  await page.goto("/settings/files");
  const files = page.locator("caffold-settings-files-page .settings-files-section");
  await expect(files.locator("label").first()).toBeVisible();
  const reference = await readLayout(files);

  await page.goto("/settings/display-language");
  const language = page.locator("caffold-settings-display-language-page .language-scroll > section");
  await expect(language.getByRole("radio", { name: "Deutsch" })).toBeChecked();
  for (const name of ["Português", "Français", "Italiano", "Русский"]) {
    await expect(language.getByRole("radio", { name, exact: true })).toBeEnabled();
  }
  await expect(language.locator("header p")).toHaveText("Diese Sprache gilt für alle Oberflächen auf diesem Caffold-Host.");
  expect(await readLayout(language)).toEqual(reference);

  for (const label of await language.locator("label").all()) {
    const offset = await label.evaluate((row) => {
      const radio = row.querySelector("input").getBoundingClientRect();
      const text = row.querySelector("span").getBoundingClientRect();
      return Math.abs((radio.top + radio.height / 2) - (text.top + text.height / 2));
    });
    expect(offset).toBeLessThanOrEqual(0.5);
  }
  await captureReviewScreenshot(page, testInfo, "display-language-de");
});

for (const { browserLocale, displayLocale, label } of [
  { browserLocale: "ja-JP", displayLocale: "ja", label: "日本語" },
  { browserLocale: "zh-TW", displayLocale: "zh-Hant", label: "繁體中文" },
  { browserLocale: "fr-CA", displayLocale: "fr", label: "Français" },
  { browserLocale: "ar-EG", displayLocale: "ar", label: "العربية" },
]) {
  test(`a browser using ${browserLocale} initializes an unconfigured host`, { tag: "@server-changes" }, async ({ browser }, testInfo) => {
    const { root, baseURL, startHost } = await isolatedLanguageHost(testInfo);
    const host = startHost();
    const context = await browser.newContext({ baseURL, locale: browserLocale, serviceWorkers: "block" });
    try {
      await pairContext(context, baseURL, root);

      const page = await context.newPage();
      await installExternalModuleDefaults(page);
      await page.goto("/settings/display-language");

      await expect(page.getByRole("radio", { name: label })).toBeChecked();
      await expect(page.locator("html")).toHaveAttribute("lang", displayLocale);
      await expect(page.locator("html")).toHaveAttribute("dir", displayLocale === "ar" ? "rtl" : "ltr");

      const settings = await context.request.get(baseURL + "/api/server/settings");
      expect(await settings.json()).toMatchObject({ displayLocale });

      if (displayLocale === "ar") {
        await captureReviewScreenshot(page, testInfo, "rtl-display-language");
      }
    } finally {
      await context.close();
      host.server.kill("SIGTERM");
      await host.exit;
    }
  });
}

test("changing the host language updates an open Note in an independent browser", {
  tag: ["@server-changes", "@webkit"]
}, async ({ browser }, testInfo) => {
  const { root, baseURL, startHost } = await isolatedLanguageHost(testInfo);
  let host = startHost();
  const writer = await browser.newContext({ baseURL, locale: "en-US", serviceWorkers: "block" });
  const reader = await browser.newContext({ baseURL, locale: "ko-KR", serviceWorkers: "block" });
  try {
    await pairContext(writer, baseURL, root);
    await pairContext(reader, baseURL, root);

    const settings = await writer.newPage();
    await installExternalModuleDefaults(settings);
    await installAgentCatalog(settings);

    await expect.poll(async () => {
      const result = await writer.request.get(baseURL + "/api/task-store/status")
        .then((response) => response.json())
        .catch(() => null);
      return result?.state;
    }).toBe("ready");

    await settings.goto("/settings/display-language");
    await expect(settings.getByRole("radio", { name: "English" })).toBeChecked();

    const notes = await reader.newPage();
    await installExternalModuleDefaults(notes);
    await installAgentCatalog(notes);

    const note = {
      id: "example", name: "Reading position", content: "# Original\n\n![Original diagram](diagram.png)\n\n![](empty.png)\n\n" + "Original paragraph.\n\n".repeat(150),
      location: [], createdAtMs: 1700000000000, updatedAtMs: 1710000000000,
      createdBy: { state: "deleted", taskId: "writer" }, updatedBy: { state: "deleted", taskId: "writer" },
    };
    await notes.route("**/api/notes", (route) => route.fulfill({ json: { directories: [], notes: [note] } }));
    await notes.route("**/api/notes/example", (route) => route.fulfill({ json: note }));
    await notes.goto("/notes/example");
    const preview = notes.locator('caffold-note-document[data-note-side="primary"] caffold-markdown-preview');
    await expect(preview.getByRole("heading", { name: "Original" })).toBeVisible();
    const images = preview.locator(".markdown-preview-image-placeholder");
    await expect(images).toHaveText(["[Image: Original diagram]", "[Image]"]);
    const paneToggle = notes.getByRole("button", { name: "Hide navigation pane" });
    await expect(paneToggle).toHaveAttribute("title", "Hide navigation pane");
    await preview.evaluate((element) => { element.scrollTop = 200; });
    await notes.getByRole("button", { name: "Note details" }).click();
    const popover = notes.locator(".notes-info-popover:popover-open");
    const label = popover.locator(".notes-info-copy-path-label");
    await expect(label).toHaveText("Copy path");

    const composer = await reader.newPage();
    await installExternalModuleDefaults(composer);
    await installAgentCatalog(composer);
    await composer.goto("/tasks/new");
    const draft = composer.locator(".task-new-form textarea[name=prompt]").filter({ visible: true });
    await expect(draft).toHaveAccessibleName("New task prompt");
    await expect(draft).toHaveAttribute("placeholder", "Ask an agent to work from the current directory");
    await draft.fill("Original draft · 초안");
    await draft.evaluate((input) => input.setSelectionRange(3, 9));

    await settings.getByRole("radio", { name: "한국어" }).check();
    await expect(label).toHaveText("경로 복사");
    await expect(images).toHaveText(["[이미지: Original diagram]", "[이미지]"]);
    await expect(notes.getByRole("button", { name: "탐색 창 숨기기" })).toHaveAttribute("title", "탐색 창 숨기기");
    await expect(composer.locator("html")).toHaveAttribute("lang", "ko");
    await expect(draft).toHaveAccessibleName("새 작업 프롬프트");
    await expect(draft).toHaveAttribute("placeholder", "에이전트에 현재 디렉터리에서 작업 요청");
    await expect(draft).toHaveValue("Original draft · 초안");
    await expect(draft).toBeFocused();
    expect(await draft.evaluate((input) => [input.selectionStart, input.selectionEnd])).toEqual([3, 9]);
    await expect(popover).toHaveAccessibleName("노트 상세 정보");
    const koreanDate = await notes.evaluate((ms) =>
      new Intl.DateTimeFormat("ko", { dateStyle: "medium", timeStyle: "short" }).format(ms), note.updatedAtMs);
    await expect(popover.locator('[data-notes-info-field="updated"] time')).toHaveText(koreanDate);
    await expect(notes.locator("html")).toHaveAttribute("lang", "ko");
    await expect(notes).toHaveURL(baseURL + "/notes/example");
    expect(await preview.evaluate((element) => element.scrollTop)).toBe(200);
    expect(JSON.parse(await readFile(join(root, "data/server.json"), "utf8")).displayLocale).toBe("ko");

    await reader.setOffline(true);
    await settings.getByRole("radio", { name: "English" }).check();
    await expect(settings.locator("html")).toHaveAttribute("lang", "en");
    await reader.setOffline(false);
    await expect(label).toHaveText("Copy path");
    await expect(notes.locator("html")).toHaveAttribute("lang", "en");
    expect(await preview.evaluate((element) => element.scrollTop)).toBe(200);

    await settings.getByRole("radio", { name: "简体中文" }).check();
    await expect(notes.locator("html")).toHaveAttribute("lang", "zh-Hans");
    await expect(label).toHaveText("复制路径");
    await expect(draft).toHaveAccessibleName("新任务提示");
    expect(JSON.parse(await readFile(join(root, "data/server.json"), "utf8")).displayLocale).toBe("zh-Hans");

    await settings.getByRole("radio", { name: "繁體中文" }).check();
    await expect(notes.locator("html")).toHaveAttribute("lang", "zh-Hant");
    await expect(label).toHaveText("複製路徑");
    await expect(draft).toHaveAccessibleName("新任務提示");
    await expect(draft).toHaveValue("Original draft · 초안");
    expect(JSON.parse(await readFile(join(root, "data/server.json"), "utf8")).displayLocale).toBe("zh-Hant");

    await settings.getByRole("radio", { name: "العربية" }).check();
    await expect(notes.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(composer.locator("html")).toHaveAttribute("lang", "ar");
    await expect(composer.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(draft).toHaveValue("Original draft · 초안");
    await expect(draft).toBeFocused();
    await expect(draft).toHaveCSS("direction", "ltr");
    await expect(preview.getByText("Original paragraph.").first()).toHaveCSS("direction", "ltr");
    await settings.getByRole("radio", { name: "English" }).check();
    await expect(notes.locator("html")).toHaveAttribute("dir", "ltr");
    await expect(composer.locator("html")).toHaveAttribute("dir", "ltr");
    await settings.getByRole("radio", { name: "繁體中文" }).check();
    await expect(notes.locator("html")).toHaveAttribute("lang", "zh-Hant");

    const installDialog = notes.locator("caffold-language-server-install-dialog");
    await installDialog.evaluate((dialog) => dialog.open({
      servers: [{ serverName: "example-ls", installCommand: "install-example", checkCommand: "example-ls --version" }],
      path: null,
    }));
    const installProblem = installDialog.getByRole("alert");
    await expect(installProblem).toHaveText("這部 Caffold 主機沒有提供使用者家目錄，因此無法開始安裝。");

    await settings.getByRole("radio", { name: "Español" }).check();
    await expect(settings.locator("html")).toHaveAttribute("lang", "es");
    await expect(installProblem).toHaveText("Este servidor de Caffold no tiene un directorio personal donde iniciar la instalación.");
    await expect(composer.locator("html")).toHaveAttribute("lang", "es");
    await expect(draft).toHaveAccessibleName("Mensaje para una tarea nueva");
    await expect(draft).toHaveValue("Original draft · 초안");

    await settings.getByRole("radio", { name: "简体中文" }).check();
    await expect(notes.locator("html")).toHaveAttribute("lang", "zh-Hans");
    await expect(installProblem).toHaveText("此 Caffold 主机未提供用户主目录，无法开始安装。");

    await settings.getByRole("radio", { name: "繁體中文" }).check();
    await expect(notes.locator("html")).toHaveAttribute("lang", "zh-Hant");
    await expect(installProblem).toHaveText("這部 Caffold 主機沒有提供使用者家目錄，因此無法開始安裝。");
    await expect(draft).toHaveAccessibleName("新任務提示");
    await expect(draft).toHaveValue("Original draft · 초안");

    await settings.getByRole("radio", { name: "Deutsch" }).check();
    await expect(notes.locator("html")).toHaveAttribute("lang", "de");
    await expect(installProblem).toHaveText("Dieser Caffold-Host stellt kein Home-Verzeichnis bereit, in dem die Installation starten kann.");
    await expect(draft).toHaveAccessibleName("Nachricht für eine neue Aufgabe");
    await expect(draft).toHaveValue("Original draft · 초안");

    await settings.close();
    await notes.close();
    await composer.close();
    host.server.kill("SIGTERM");
    await host.exit;
    host = startHost();

    await expect.poll(async () => {
      const result = await writer.request.get(baseURL + "/api/server/settings")
        .then((response) => response.json())
        .catch(() => null);
      return result?.displayLocale;
    }).toBe("de");

    const fresh = await browser.newContext({ baseURL, locale: "en-US", serviceWorkers: "block" });
    try {
      await pairContext(fresh, baseURL, root);

      const reopened = await fresh.newPage();
      await installExternalModuleDefaults(reopened);
      await reopened.goto("/settings/display-language");
      await expect(reopened.getByRole("radio", { name: "Deutsch" })).toBeChecked();
      await expect(reopened.locator("html")).toHaveAttribute("lang", "de");
    } finally {
      await fresh.close();
    }
  } finally {
    await writer.close();
    await reader.close();
    host.server.kill("SIGTERM");
    await host.exit;
  }
});

test("the installed app uses the host language for installation and offline navigation", { tag: "@server-changes" }, async ({ browser }, testInfo) => {
  const { root, baseURL, startHost } = await isolatedLanguageHost(testInfo);
  const host = startHost();
  const context = await browser.newContext({ baseURL, locale: "pt-BR", serviceWorkers: "allow" });
  try {
    await pairContext(context, baseURL, root);

    const page = await context.newPage();
    await installExternalModuleDefaults(page);
    await page.goto("/settings/display-language");
    await expect(page.getByRole("radio", { name: "Português" })).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("lang", "pt");

    const module = "/assets/pages/(task-workspace)/settings/display-language/page.locale.js";
    await expect.poll(() => page.evaluate(async (path) => {
      const cached = await caches.match(path);
      return cached?.ok ?? false;
    }, module), { timeout: 30_000 }).toBe(true);
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

    const cdp = await context.newCDPSession(page);
    await expect.poll(async () => JSON.parse((await cdp.send("Page.getAppManifest")).data)).toMatchObject({
      lang: "pt",
      description: "Analise e gerencie tarefas de agentes no navegador.",
    });
    await page.getByRole("radio", { name: "English" }).check();
    await expect.poll(async () => JSON.parse((await cdp.send("Page.getAppManifest")).data)).toMatchObject({
      lang: "en",
      description: "A browser-based review and control surface for agent-assisted development.",
    });
    await page.getByRole("radio", { name: "Русский" }).check();
    await expect.poll(async () => JSON.parse((await cdp.send("Page.getAppManifest")).data)).toMatchObject({
      lang: "ru",
      description: "Проверяйте задачи агентов и управляйте ими в браузере.",
    });
    await page.getByRole("radio", { name: "العربية" }).check();
    await expect.poll(async () => JSON.parse((await cdp.send("Page.getAppManifest")).data)).toMatchObject({
      lang: "ar",
      dir: "rtl",
      description: "راجع مهام الوكلاء وأدرها في المتصفح.",
    });
    await cdp.detach();

    // Closing the online window releases its live update stream so the host
    // can shut down before the installed shell starts again without a network.
    await page.close();
    host.server.kill("SIGTERM");
    await host.exit;
    await context.setOffline(true);
    const offline = await context.newPage();
    await installExternalModuleDefaults(offline);
    await offline.goto("/settings/display-language");

    // No host information loads until the server can confirm the session.
    await expect(offline.locator("#offline")).toBeVisible();
    await expect(offline.locator("html")).toHaveAttribute("lang", "pt");
    await expect(offline.locator("caffold-app-shell")).toHaveCount(0);
    const text = await offline.evaluate(async (path) => (await fetch(path, { cache: "no-store" })).text(), module);
    expect(text).toContain("todas as telas");
    expect(text).toContain("всех экранах");
    expect(text).toContain("every screen");

    await offline.evaluate(async () => {
      const shell = (await caches.keys()).find((key) => key.startsWith("caffold-shell-"));
      await (await caches.open(shell)).delete("/");
    });
    const response = await offline.goto("/notes");
    expect(response.status()).toBe(504);
    expect(response.headers()["content-language"]).toBe("ar");
    await expect(offline.locator("body")).toHaveText("تعذّر تحميل Caffold.");
  } finally {
    await context.close();
    if (!host.server.killed) host.server.kill("SIGTERM");
    await host.exit;
  }
});

test("a rejected language selection stays on the saved radio and can be retried", { tag: "@server-changes" }, async ({ page }) => {
  await installExternalModuleDefaults(page);
  let saved = "ko";
  let refuse = true;
  await page.route("**/api/server/settings", async (route) => {
    if (route.request().method() === "PATCH") {
      if (refuse) return route.fulfill({ status: 500, json: { error: { code: "write_failed", message: "disk" } } });
      saved = route.request().postDataJSON().displayLocale;
    }
    return route.fulfill({ json: { name: "Caffold", icon: "default", icons: [], displayLocale: saved } });
  });

  await page.goto("/settings/display-language");
  const korean = page.getByRole("radio", { name: "한국어" });
  await expect(korean).toBeChecked();
  await page.getByRole("radio", { name: "English" }).click();
  const settings = page.locator("caffold-settings-display-language-page");
  await expect(settings.getByRole("alert")).toContainText("저장하지 못했습니다");
  await expect(korean).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");

  refuse = false;
  await page.getByRole("radio", { name: "English" }).check();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(settings.getByRole("alert")).toHaveCount(0);
});

test("draws Retry for an unreadable host language like the other Settings pages' Retry", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installBrowserDefaults(page);
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({ status: 500, json: { error: { code: "server_settings_unavailable", message: "unavailable" } } }),
  );
  await page.route("**/api/voice/settings", (route) =>
    route.fulfill({ status: 500, json: { error: { code: "voice_settings_unavailable", message: "unavailable" } } }),
  );

  await page.goto("/settings/display-language");
  const retry = page.locator("caffold-settings-display-language-page").getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  const look = await buttonLook(retry);

  await page.locator("caffold-settings-navigator").getByText("Voice Input", { exact: true }).click();
  const voiceRetry = page.locator("caffold-settings-voice-page").getByRole("button", { name: "Retry" });
  await expect(voiceRetry).toBeVisible();
  expect(look).toEqual(await buttonLook(voiceRetry));
});

// Each test can change or stop its host without affecting another browser's
// settings or the shared suite server.
async function pairContext(context, baseURL, root) {
  await expect.poll(async () => {
    const health = await fetch(baseURL + "/api/health").catch(() => null);
    return health?.ok;
  }).toBe(true);

  const state = await registerBrowser(baseURL, join(root, "data"));
  await context.addCookies(state.cookies);
}

async function isolatedLanguageHost(testInfo) {
  const root = testInfo.outputPath("host");
  await mkdir(root, { recursive: true });
  const port = await selectPlaywrightServerPort("CAFFOLD_LANGUAGE_TEST_PORT");
  const baseURL = `http://127.0.0.1:${port}`;
  const startHost = () => {
    const server = spawn(repositoryPath("target", "debug", "caffold"), [
      "serve", "--host", "127.0.0.1", "--port", String(port),
      "--root", root, "--data-dir", join(root, "data"), "--worktree-root", join(root, "worktrees"),
    ], {
      stdio: "ignore",
      env: {
        ...process.env,
        CODEX_HOME: join(root, "codex"),
        CAFFOLD_CODEX_BIN: repositoryPath("caffold", "tests", "fixtures", "fake-codex"),
        CAFFOLD_LATEST_RELEASE_URL: "http://127.0.0.1:9/",
      },
    });
    return { server, exit: once(server, "exit") };
  };
  return { root, baseURL, startHost };
}
