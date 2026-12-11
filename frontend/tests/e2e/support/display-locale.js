import { expect } from "@playwright/test";

// An inline module lets the browser apply the locale without Playwright
// awaiting a page.evaluate promise that Chromium can garbage-collect.
export async function setPageDisplayLocale(page, locale) {
  await page.addScriptTag({
    type: "module",
    content: `
      import { applyDisplayLocale } from "/assets/localization.js";
      applyDisplayLocale(${JSON.stringify(locale)});
    `,
  });
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
}
