import { expect, test } from "@playwright/test";

test("installs upstream presets and draws the Nerd Font symbols inside a code cell", { tag: "@server-changes" }, async ({ page }) => {
  const externalFontRequests = [];
  page.on("request", (request) => {
    if (request.resourceType() === "font" && new URL(request.url()).origin !== new URL(page.url()).origin) {
      externalFontRequests.push(request.url());
    }
  });

  await page.goto("/settings/fonts");
  const browser = page.locator("caffold-settings-fonts-page");
  const list = async () => (await (await page.request.get("/api/fonts")).json()).presets;
  const catalog = await list();
  expect(catalog).toHaveLength(13);

  for (const preset of catalog) {
    await browser.locator(`[data-preset="${preset.id}"]`).getByRole("button", { name: "Download" }).click();
  }
  await expect.poll(async () => (await list()).map(({ state, error }) => error ?? state), {
    timeout: 180_000,
  }).toEqual(catalog.map(() => "present"));

  await browser.getByLabel("Interface font").selectOption("pretendard");
  await browser.getByLabel("Code font").selectOption("geist-mono");
  await expect.poll(() => page.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    return [css.getPropertyValue("--font-ui"), css.getPropertyValue("--font-code")].join(" ");
  })).toMatch(/Caffold font pretendard.*Caffold font geist-mono/);

  const metrics = await page.evaluate(async () => {
    await document.fonts.ready;
    const canvas = document.createElement("canvas").getContext("2d");
    canvas.font = '24px "Caffold font pretendard"';
    const hangul = canvas.measureText("한글");
    canvas.font = '400 24px "Caffold font geist-mono"';
    const narrow = canvas.measureText("iiii").width;
    const wide = canvas.measureText("WWWW").width;
    return { hangulInk: hangul.actualBoundingBoxAscent, narrow, wide };
  });
  expect(metrics.hangulInk).toBeGreaterThan(0);
  expect(metrics.wide).toBe(metrics.narrow);
  expect(metrics.narrow).toBeGreaterThan(0);

  const presets = catalog.filter((preset) => preset.nerdFont).map((preset) => preset.id);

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

  expect(externalFontRequests).toEqual([]);
});
