import { expect, test } from "@playwright/test";
import { activateActionHint, workspaceTargets } from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { routeHostFaces } from "./support/host-fonts.js";
import { captureReviewScreenshot, mockAgentModels } from "./support/task-fixtures.js";

const SETTINGS_KEY = "caffold:settings";
const UPLOAD_ID = "upload-6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";
const DEFAULT_CODE_STACK = '"Caffold GeistMono Nerd Font", ui-monospace, monospace';

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

function preset(id, name, role, bytes, state = "absent", extra = {}) {
  return { id, name, role, nerdFont: name.includes("Nerd Font"), bytes, state, ...extra };
}

const INTER = preset("inter", "Inter", "interface", 352_240);
const PRETENDARD = preset("pretendard", "Pretendard", "interface", 2_057_688);
const JETBRAINS = preset("jetbrains-mono", "JetBrains Mono", "code", 186_752);
const JETBRAINS_NERD = preset("jetbrains-mono-nerd-font", "JetBrainsMono Nerd Font", "code", 2_167_756);
const OXPROTO = preset("0xproto", "0xProto", "code", 113_208);
const BERKELEY = {
  id: UPLOAD_ID,
  name: "Berkeley Mono",
  roles: ["code"],
  variable: false,
  missing: null,
  bytes: 131_072,
};
const OPERATOR = {
  id: "upload-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  name: "Operator Mono",
  roles: ["code"],
  variable: false,
  missing: "bold",
  bytes: 71_680,
};

/**
 * Answers Settings → Fonts from `host.fonts`, which a test changes to move
 * the host along, and records each change the page asks for.
 */
async function installHostFonts(page, host) {
  const requests = [];
  await page.route("**/api/fonts", (route) => route.fulfill({ json: host.fonts }));
  await page.route("**/api/fonts/presets/*/download", (route) => {
    const id = route.request().url().split("/").at(-2);
    requests.push(["download", id]);
    host.onDownload?.(id);
    return route.fulfill({ json: host.fonts });
  });
  await page.route("**/api/fonts/presets/*", (route) => {
    const id = route.request().url().split("/").at(-1);
    requests.push([route.request().method(), id]);
    host.onRemovePreset?.(id);
    return route.fulfill({ json: host.fonts });
  });
  await page.route("**/api/fonts/uploads", (route) => {
    const body = route.request().postDataBuffer();
    requests.push(["upload", body.toString(), route.request().headers()["content-type"]]);
    const answer = host.onUpload(body.toString());
    return answer.error
      ? route.fulfill({ status: 422, json: { error: answer.error } })
      : route.fulfill({ json: { font: answer.font, fonts: host.fonts } });
  });
  await page.route("**/api/fonts/uploads/*", (route) => {
    const id = route.request().url().split("/").at(-1);
    requests.push([route.request().method(), id]);
    host.fonts = { ...host.fonts, uploads: host.fonts.uploads.filter((font) => font.id !== id) };
    return route.fulfill({ json: host.fonts });
  });
  return requests;
}

async function chooseFonts(page, settings) {
  await page.addInitScript(
    ({ key, value }) => localStorage.setItem(key, JSON.stringify(value)),
    { key: SETTINGS_KEY, value: settings },
  );
}

function token(page, name) {
  return page.evaluate(
    (property) => getComputedStyle(document.documentElement).getPropertyValue(property).trim(),
    name,
  );
}

test("lays out this browser's choices, the presets, and the uploads with their states", { tag: "@desktop" }, async ({
  page,
}, testInfo) => {
  await installHostFonts(page, {
    fonts: {
      presets: [
        { ...INTER, state: "present" },
        JETBRAINS,
        { ...JETBRAINS_NERD, state: "downloading", received: 1_083_878 },
        { ...OXPROTO, state: "failed", error: "The font download failed checksum verification." },
      ],
      uploads: [BERKELEY, OPERATOR],
    },
  });
  await page.goto("/settings/fonts");

  const fonts = page.locator("caffold-settings-fonts-page");
  await expect(page.locator("#settings-workspace-title")).toHaveText("Fonts");
  await expect(fonts.locator("section h3")).toHaveText([
    "This browser",
    "Available to download · 344 KB on this host",
    "Uploaded · 198 KB",
  ]);
  // Each section says what it holds and what Caffold decides for it, just under its heading.
  const guides = fonts.locator(".settings-fonts-guide");
  await expect(guides).toHaveText([
    "Each menu lists the built-in fonts and the fonts on this host that can be used for it.",
    "Fonts Caffold offers. Download fetches one from caffold.dev to this host.",
    "TTF or OTF files up to 100 MB. Caffold reads each file to see where it can be used: " +
      "Interface font: a variable font covering weights 400 to 700. " +
      "Code font: a monospaced font, as one variable file or a Regular (400) and a Bold (700) file. " +
      "Files of one family are kept together as one font.",
  ]);
  expect(
    await guides.evaluateAll((elements) =>
      elements.map((guide) => Math.round(guide.getBoundingClientRect().top - guide.previousElementSibling.getBoundingClientRect().bottom)),
    ),
  ).toEqual([4, 4, 4]);
  const presetRows = fonts.locator("li[data-preset]");
  await expect(presetRows.locator(".settings-fonts-copy")).toHaveText([
    /Inter\s*Interface · Downloaded · 344 KB/,
    /JetBrains Mono\s*Code · 182 KB/,
    /JetBrainsMono Nerd Font\s*Code · Downloading 50% of 2.1 MB/,
    /0xProto\s*Code · The font download failed checksum verification\. · 111 KB/,
  ]);
  await expect(presetRows.locator("button")).toHaveText(["Delete", "Download", "Cancel", "Download"]);
  const uploadRows = fonts.locator("li[data-upload]");
  await expect(uploadRows.locator(".settings-fonts-copy")).toHaveText([
    /Berkeley Mono\s*Code · Regular and Bold · 128 KB/,
    /Operator Mono\s*Code · Bold \(700\) file needed · 70 KB/,
  ]);
  await expect(uploadRows.nth(0).locator("button")).toHaveText(["Delete"]);
  await expect(uploadRows.nth(1).locator("button")).toHaveText(["Add Bold file", "Delete"]);
  for (const button of await fonts.locator(".settings-fonts-button:visible").all()) {
    await expect(button.locator("svg")).toHaveCount(1);
  }

  // Each menu offers only what the host has for that role.
  const uiSelect = fonts.locator('select[data-typeface-setting="uiTypefacePreset"]');
  const codeSelect = fonts.locator('select[data-typeface-setting="codeTypefacePreset"]');
  await expect(uiSelect.locator(":scope > option")).toHaveText(["Geist Sans", "Inter", "System"]);
  await expect(uiSelect.locator("optgroup")).toHaveCount(0);
  await expect(codeSelect.locator(":scope > option")).toHaveText(["System Mono"]);
  await expect(codeSelect.locator('optgroup[label="Nerd Fonts"] > option')).toHaveText([
    "GeistMono Nerd Font",
  ]);
  await expect(codeSelect.locator('optgroup[label="Uploaded"] > option')).toHaveText([
    "Berkeley Mono",
  ]);
  await expect(codeSelect).toHaveValue("geist-mono-nerd-font");

  // The browser's own list opens, under a Lucide arrow drawn over the box, at
  // Settings' text size.
  await expect(codeSelect).toHaveCSS("appearance", "none");
  await expect(codeSelect).toHaveCSS("font-size", "14px");
  const arrow = await codeSelect.evaluate((select) => {
    const icon = select.parentElement.shadowRoot.querySelector(".select-chevron");
    const box = select.getBoundingClientRect();
    const glyph = icon.getBoundingClientRect();
    return { right: box.right - glyph.right, centered: Math.abs(box.top + box.height / 2 - (glyph.top + glyph.height / 2)) };
  });
  expect(arrow.right).toBeGreaterThan(0);
  expect(arrow.centered).toBeLessThanOrEqual(1);

  // Sections stand 32px apart.
  const gaps = await fonts.evaluate((element) =>
    [...element.shadowRoot.querySelectorAll(".settings-content-section > section")].map(
      (section) => getComputedStyle(section).marginTop,
    ),
  );
  expect(gaps).toEqual(["32px", "32px", "32px"]);
  await expect(fonts.locator(".settings-fonts-notice")).toHaveCount(0);
  await captureReviewScreenshot(page, testInfo, "settings-fonts-layout");
});

test("draws a chosen font once its faces load, keeps it across reloads, and resets it", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installHostFonts(page, {
    fonts: { presets: [{ ...PRETENDARD, state: "present" }, { ...JETBRAINS, state: "present" }], uploads: [] },
  });
  await routeHostFaces(page, ["pretendard", "jetbrains-mono"]);
  await page.goto("/settings/fonts");

  const fonts = page.locator("caffold-settings-fonts-page");
  const codeSelect = fonts.locator('select[data-typeface-setting="codeTypefacePreset"]');
  const uiSelect = fonts.locator('select[data-typeface-setting="uiTypefacePreset"]');
  const resetCode = fonts.locator('button[data-action="reset-typeface"][data-typeface-setting="codeTypefacePreset"]');
  await expect(codeSelect.locator(":scope > option")).toHaveText(["JetBrains Mono", "System Mono"]);
  await expect(resetCode).toBeHidden();

  await codeSelect.selectOption("jetbrains-mono");
  await expect(page.locator("html")).toHaveAttribute("data-code-typeface-preset", "jetbrains-mono");
  await expect
    .poll(() => token(page, "--font-code"))
    .toBe(`"Caffold font jetbrains-mono", ${DEFAULT_CODE_STACK}`);
  expect(
    await page.evaluate(() => [
      document.fonts.check('400 13px "Caffold font jetbrains-mono"'),
      document.fonts.check('700 13px "Caffold font jetbrains-mono"'),
    ]),
  ).toEqual([true, true]);
  await expect(resetCode).toBeVisible();

  await uiSelect.selectOption("pretendard");
  await expect.poll(() => token(page, "--font-ui")).toMatch(/^"Caffold font pretendard"/);
  // A variable interface font draws its in-between weights as themselves.
  expect(
    await page.evaluate(() => {
      const context = document.createElement("canvas").getContext("2d");
      const advance = (weight) => {
        context.font = `${weight} 24px "Caffold font pretendard"`;
        return context.measureText("Review 검토").width;
      };
      return advance(400) !== advance(600);
    }),
  ).toBe(true);
  await expect
    .poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), SETTINGS_KEY))
    .toMatchObject({ uiTypefacePreset: "pretendard", codeTypefacePreset: "jetbrains-mono" });

  await page.reload();
  await expect(codeSelect).toHaveValue("jetbrains-mono");
  await expect.poll(() => token(page, "--font-code")).toMatch(/^"Caffold font jetbrains-mono"/);

  await resetCode.click();
  await expect(codeSelect).toHaveValue("geist-mono-nerd-font");
  await expect(resetCode).toBeHidden();
  expect(await token(page, "--font-code")).toBe(DEFAULT_CODE_STACK);
  await expect(uiSelect).toHaveValue("pretendard");
});

test("says what draws instead of a font the host lacks, and downloads it there", { tag: "@server-changes" }, async ({
  page,
}) => {
  await chooseFonts(page, { codeTypefacePreset: "jetbrains-mono" });
  const host = {
    fonts: { presets: [JETBRAINS], uploads: [] },
    onDownload: () => {
      host.fonts = { presets: [{ ...JETBRAINS, state: "downloading", received: 0 }], uploads: [] };
    },
  };
  const requests = await installHostFonts(page, host);
  await routeHostFaces(page, ["jetbrains-mono"]);
  await page.route("**/api/fonts/jetbrains-mono/faces", (route) =>
    host.fonts.presets[0].state === "present"
      ? route.fallback()
      : route.fulfill({ status: 404, json: { error: { code: "font_not_found" } } }),
  );
  await page.goto("/settings/fonts");

  const fonts = page.locator("caffold-settings-fonts-page");
  const codeSelect = fonts.locator('select[data-typeface-setting="codeTypefacePreset"]');
  const notice = fonts.locator('[data-typeface-role="code"] .settings-fonts-notice');
  await expect(notice).toHaveAttribute("data-notice", "not-on-host");
  await expect(notice).toContainText(
    "JetBrains Mono isn't on this host, so code uses GeistMono Nerd Font until it is downloaded.",
  );
  await expect(codeSelect).toHaveValue("jetbrains-mono");
  await expect(codeSelect.locator(":scope > option").first()).toHaveText("JetBrains Mono");
  expect(await token(page, "--font-code")).toBe(DEFAULT_CODE_STACK);

  await notice.getByRole("button", { name: "Download JetBrains Mono" }).click();
  expect(requests).toEqual([["download", "jetbrains-mono"]]);
  await expect(notice.getByRole("button")).toHaveCount(0);
  await expect(fonts.locator('li[data-preset="jetbrains-mono"]')).toContainText("Downloading 0% of 182 KB");

  host.fonts = { presets: [{ ...JETBRAINS, state: "present" }], uploads: [] };
  await expect(notice).toHaveCount(0);
  await expect.poll(() => token(page, "--font-code")).toMatch(/^"Caffold font jetbrains-mono"/);
});

test("says when this browser cannot read a font the host has", { tag: "@server-steady" }, async ({ page }) => {
  await chooseFonts(page, { codeTypefacePreset: UPLOAD_ID });
  await installHostFonts(page, {
    fonts: { presets: [], uploads: [{ ...BERKELEY, name: "Broken Mono" }] },
  });
  await routeHostFaces(page, [], {
    [UPLOAD_ID]: [
      [Buffer.from("not a font"), "400", "truetype"],
      [Buffer.from("not a font either"), "700", "truetype"],
    ],
  });
  await page.goto("/settings/fonts");

  const notice = page.locator('caffold-settings-fonts-page [data-typeface-role="code"] .settings-fonts-notice');
  await expect(notice).toHaveAttribute("data-notice", "unreadable");
  await expect(notice).toHaveText("This browser can't read Broken Mono, so code uses GeistMono Nerd Font.");
  expect(await token(page, "--font-code")).toBe(DEFAULT_CODE_STACK);
});

test("says when the chosen upload still needs a file, and when it is gone", { tag: "@server-steady" }, async ({
  page,
}) => {
  await chooseFonts(page, { codeTypefacePreset: OPERATOR.id });
  await installHostFonts(page, { fonts: { presets: [], uploads: [OPERATOR] } });
  await routeHostFaces(page, []);
  await page.goto("/settings/fonts");

  const fonts = page.locator("caffold-settings-fonts-page");
  const codeSelect = fonts.locator('select[data-typeface-setting="codeTypefacePreset"]');
  const notice = fonts.locator('[data-typeface-role="code"] .settings-fonts-notice');
  await expect(notice).toHaveAttribute("data-notice", "missing-file");
  await expect(notice).toHaveText("Operator Mono needs its Bold (700) file, so code uses GeistMono Nerd Font.");
  await expect(codeSelect.locator(":scope > option").first()).toHaveText("Operator Mono");

  await fonts.getByRole("button", { name: "Delete Operator Mono" }).click();
  await expect(notice).toHaveAttribute("data-notice", "not-on-host");
  await expect(notice).toHaveText("The chosen font isn't on this host, so code uses GeistMono Nerd Font.");
  await expect(codeSelect).toHaveValue(OPERATOR.id);
  await expect(codeSelect.locator(":scope > option").first()).toHaveText("Unavailable font");
  expect(await token(page, "--font-code")).toBe(DEFAULT_CODE_STACK);
});

test("downloads, cancels, and deletes presets from their rows", { tag: "@server-changes" }, async ({ page }) => {
  const host = {
    fonts: { presets: [JETBRAINS], uploads: [] },
    onDownload: () => {
      host.fonts = { presets: [{ ...JETBRAINS, state: "downloading", received: 93_376 }], uploads: [] };
    },
    onRemovePreset: () => {
      host.fonts = { presets: [JETBRAINS], uploads: [] };
    },
  };
  const requests = await installHostFonts(page, host);
  await page.goto("/settings/fonts");

  const row = page.locator('caffold-settings-fonts-page li[data-preset="jetbrains-mono"]');
  await row.getByRole("button", { name: "Download JetBrains Mono" }).click();
  await expect(row).toContainText("Code · Downloading 50% of 182 KB");
  await row.getByRole("button", { name: "Cancel downloading JetBrains Mono" }).click();
  await expect(row).toContainText("Code · 182 KB");

  host.onDownload = () => {
    host.fonts = { presets: [{ ...JETBRAINS, state: "present" }], uploads: [] };
  };
  await row.getByRole("button", { name: "Download JetBrains Mono" }).click();
  await expect(row).toContainText("Code · Downloaded · 182 KB");
  await expect(page.locator("caffold-settings-fonts-page section h3").nth(1)).toHaveText(
    "Available to download · 182 KB on this host",
  );
  await row.getByRole("button", { name: "Delete JetBrains Mono" }).click();
  await expect(row).toContainText("Code · 182 KB");
  expect(requests).toEqual([
    ["download", "jetbrains-mono"],
    ["DELETE", "jetbrains-mono"],
    ["download", "jetbrains-mono"],
    ["DELETE", "jetbrains-mono"],
  ]);
});

test("uploads several files at once, by choosing or dropping, and lists the refused ones", { tag: "@server-steady" }, async ({
  page,
}) => {
  const host = {
    fonts: { presets: [], uploads: [] },
    onUpload: (body) => {
      if (body === "italic") {
        return { error: { code: "font_italic", message: "Italic fonts are not used." } };
      }
      const font = body === "regular" ? OPERATOR : { ...OPERATOR, missing: null, bytes: 143_360 };
      host.fonts = { presets: [], uploads: [font] };
      return { font };
    },
  };
  const requests = await installHostFonts(page, host);
  await page.goto("/settings/fonts");

  const fonts = page.locator("caffold-settings-fonts-page");
  await expect(fonts.locator(".settings-fonts-none")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await fonts.getByRole("button", { name: "Upload fonts" }).click();
  const fileChooser = await chooser;
  expect(fileChooser.isMultiple()).toBe(true);
  await fileChooser.setFiles([
    { name: "OperatorMono-Regular.ttf", mimeType: "font/ttf", buffer: Buffer.from("regular") },
    { name: "OperatorMono-Italic.ttf", mimeType: "font/ttf", buffer: Buffer.from("italic") },
  ]);
  await expect(fonts.locator(".settings-fonts-rejected")).toHaveText(
    "OperatorMono-Italic.ttf — Italic fonts are not used.",
  );
  const row = fonts.locator("li[data-upload]");
  await expect(row).toContainText("Operator Mono");
  await expect(row).toContainText("Code · Bold (700) file needed · 70 KB");
  await expect(fonts.locator(".settings-fonts-none")).toBeHidden();

  const section = fonts.locator("section[data-fonts-uploads]");
  const dropped = await section.evaluateHandle(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["bold"], "OperatorMono-Bold.otf", { type: "font/otf" }));
    return dataTransfer;
  });
  await section.dispatchEvent("dragover", { dataTransfer: dropped });
  await section.dispatchEvent("drop", { dataTransfer: dropped });
  await expect(row).toContainText("Code · Regular and Bold · 140 KB");
  await expect(fonts.locator(".settings-fonts-rejected")).toBeHidden();
  expect(requests).toEqual([
    ["upload", "regular", "application/octet-stream"],
    ["upload", "italic", "application/octet-stream"],
    ["upload", "bold", "application/octet-stream"],
  ]);

  await row.getByRole("button", { name: "Delete Operator Mono" }).click();
  await expect(row).toHaveCount(0);
  await expect(fonts.locator(".settings-fonts-none")).toBeVisible();
});

test("keeps row buttons beside their text and puts a font choice under its label on a narrow page", { tag: "@phone" }, async ({
  page,
}) => {
  await chooseFonts(page, { codeTypefacePreset: "jetbrains-mono" });
  await installHostFonts(page, {
    fonts: { presets: [JETBRAINS], uploads: [BERKELEY, OPERATOR] },
  });
  await page.goto("/settings/fonts");

  const fonts = page.locator("caffold-settings-fonts-page");
  await expect(fonts.locator("li[data-upload]")).toHaveCount(2);
  await expect(fonts.locator('[data-typeface-role="code"] .settings-fonts-notice button')).toBeVisible();
  const layout = await fonts.evaluate((element) => {
    const root = element.shadowRoot;
    const box = (node) => node.getBoundingClientRect();
    const below = (text, control) => box(control).top >= box(text).bottom - 1;
    const alignedLeft = (text, control) => Math.abs(box(control).left - box(text).left) <= 1;
    const beside = (row) =>
      [...row.querySelectorAll("button")].every(
        (button) =>
          box(button).left >= box(row.querySelector(".settings-fonts-copy")).right &&
          Math.abs(box(button).right - box(row).right) <= 1,
      );
    const choice = root.querySelector('[data-typeface-role="code"] .settings-fonts-choice');
    const notice = root.querySelector('[data-typeface-role="code"] .settings-fonts-notice');
    const [single, double] = root.querySelectorAll("li[data-upload]");
    const [add, remove] = double.querySelectorAll("button");
    return {
      select: [below(choice.querySelector(".settings-fonts-copy"), choice.querySelector("select")),
        alignedLeft(choice.querySelector(".settings-fonts-copy"), choice.querySelector("select"))],
      notice: [below(notice.querySelector("span"), notice.querySelector("button")),
        alignedLeft(notice.querySelector("span"), notice.querySelector("button"))],
      rowsBeside: [root.querySelector("li[data-preset]"), single, double].map(beside),
      twoButtonsStacked: box(remove).top >= box(add).bottom,
      deleteKeepsItsWidth: Math.abs(box(remove).width - box(single.querySelector("button")).width) <= 1 &&
        box(add).width > box(remove).width,
      overflow: root.querySelector(".settings-content-scroll").scrollWidth >
        root.querySelector(".settings-content-scroll").clientWidth,
    };
  });
  expect(layout).toEqual({
    select: [true, true],
    notice: [true, true],
    rowsBeside: [true, true, true],
    twoButtonsStacked: true,
    deleteKeepsItsWidth: true,
    overflow: false,
  });
});

test("reaches every Fonts control through Action Hints", { tag: "@server-steady" }, async ({ page }) => {
  await installHostFonts(page, {
    fonts: { presets: [{ ...JETBRAINS, state: "present" }], uploads: [OPERATOR] },
  });
  await page.goto("/settings/fonts");

  const fonts = page.locator("caffold-settings-fonts-page");
  await expect(fonts.locator("li[data-upload]")).toBeVisible();
  await expect.poll(() => workspaceTargets(page, "settings:fonts:")).toEqual([
    ["typeface:uiTypefacePreset", "Choose interface font (current Geist Sans)"],
    ["typeface:codeTypefacePreset", "Choose code font (current GeistMono Nerd Font)"],
    ["delete:row:jetbrains-mono", "Delete JetBrains Mono"],
    ["upload", "Upload fonts"],
    [`add-file:${OPERATOR.id}`, "Add Bold file for Operator Mono"],
    [`delete-upload:${OPERATOR.id}`, "Delete Operator Mono"],
  ]);

  const codeSelect = fonts.locator('select[data-typeface-setting="codeTypefacePreset"]');
  await activateActionHint(page, "Choose code font (current GeistMono Nerd Font)");
  await expect(codeSelect).toBeFocused();
});

test("draws Nerd Fonts Powerline symbols and icons inside the code cell", { tag: "@server-steady" }, async ({
  page,
}) => {
  const presets = [
    "d2-koding-ligature-nerd-font",
    "0xproto-nerd-font",
    "blex-mono-nerd-font",
    "jetbrains-mono-nerd-font",
    "monaspice-ne-nerd-font",
  ];
  await routeHostFaces(page, presets);
  await page.goto("/settings/fonts");

  // The built-in face, and each preset's Regular face as the host serves it.
  const families = await page.evaluate(async (ids) => {
    const loaded = ["Caffold GeistMono Nerd Font"];
    for (const id of ids) {
      const { faces } = await (await fetch(`/api/fonts/${id}/faces`)).json();
      const family = `Nerd test ${id}`;
      const face = new FontFace(family, `url("${faces[0].url}")`, { weight: "400" });
      document.fonts.add(await face.load());
      loaded.push(family);
    }
    return loaded;
  }, presets);

  for (const family of families) {
    const glyphs = await page.evaluate(async (family) => {
      const font = `400 40px "${family}"`;
      await document.fonts.load(font, "M");
      const context = document.createElement("canvas").getContext("2d");
      context.font = font;
      const letter = context.measureText("M");
      const arrow = context.measureText("\uE0B0");
      const folder = context.measureText("\uF07B");
      return {
        cellWidth: letter.width,
        lineAscent: letter.fontBoundingBoxAscent,
        lineDescent: letter.fontBoundingBoxDescent,
        arrowWidth: arrow.width,
        arrowAscent: arrow.actualBoundingBoxAscent,
        arrowDescent: arrow.actualBoundingBoxDescent,
        folderWidth: folder.width,
        folderLeft: -folder.actualBoundingBoxLeft,
        folderRight: folder.actualBoundingBoxRight,
      };
    }, family);

    // The Powerline arrow fills the line box so adjacent segments join, and
    // the icon stays within one cell of the terminal grid. Chromium rounds the
    // line box to whole pixels and on Linux may move a pixel from its ascent to
    // its descent, so each edge is allowed one pixel.
    expect(glyphs.arrowWidth, family).toBe(glyphs.cellWidth);
    expect(glyphs.arrowAscent, family).toBeGreaterThanOrEqual(glyphs.lineAscent - 1);
    expect(glyphs.arrowDescent, family).toBeGreaterThanOrEqual(glyphs.lineDescent - 1);
    expect(glyphs.folderWidth, family).toBe(glyphs.cellWidth);
    expect(glyphs.folderLeft, family).toBeGreaterThanOrEqual(-0.5);
    expect(glyphs.folderRight, family).toBeLessThanOrEqual(glyphs.cellWidth + 0.5);
  }
});
