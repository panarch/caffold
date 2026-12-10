import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { waitForDialogMotion } from "../support/dialog-frame.js";
import {
  installManualDefaults,
  installManualRepository,
  installManualTasks,
  MANUAL_TASKS,
} from "../support/manual-fixture.js";

// One content dialog in the page, opened from a button that takes the focus
// back when it closes, once it has stopped moving.
async function openContentDialog(
  page,
  { heading = "Output", subheading = "", fitContent = false, content = "<p>What the dialog shows.</p>" } = {},
) {
  await page.goto("/");
  await page.evaluate(() => customElements.whenDefined("caffold-task-content-dialog"));
  await page.evaluate(
    ({ heading, subheading, fitContent, content }) => {
      document.querySelector("#content-dialog-probe")?.remove();
      const holder = document.createElement("div");
      holder.id = "content-dialog-probe";
      // Above the app, which fills the page.
      holder.style.cssText = "position: fixed; inset: auto 0 0 auto; z-index: 2147483647";
      const opener = document.createElement("button");
      opener.textContent = "Open";
      const dialog = document.createElement("caffold-task-content-dialog");
      dialog.heading = heading;
      dialog.subheading = subheading;
      dialog.closeLabel = "Close output";
      dialog.keyboardId = "content-dialog-probe";
      dialog.fitContent = fitContent;
      dialog.innerHTML = content;
      opener.addEventListener("click", () => dialog.show({ opener }));
      holder.append(opener, dialog);
      document.body.append(holder);
    },
    { heading, subheading, fitContent, content },
  );
  await page.locator("#content-dialog-probe > button").click();
  const dialog = page.locator("#content-dialog-probe caffold-task-content-dialog > dialog");
  await expect(dialog).toHaveAttribute("open", "");
  await waitForDialogMotion(dialog);
  return dialog;
}

test("is a window in the middle of a wide screen and a sheet along the bottom of a phone", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  await installBrowserDefaults(page);
  const dialog = await openContentDialog(page);
  const frame = await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      left: box.left,
      right: innerWidth - box.right,
      bottom: innerHeight - box.bottom,
      borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      corners: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius],
    };
  });
  if (testInfo.project.name === "phone") {
    expect(frame).toEqual({
      left: 0,
      right: 0,
      bottom: 0,
      borders: ["1px", "0px", "0px", "0px"],
      corners: ["16px", "16px", "0px", "0px"],
    });
  } else {
    expect(Math.abs(frame.left - frame.right)).toBeLessThan(1);
    expect(frame.borders).toEqual(["1px", "1px", "1px", "1px"]);
    expect(frame.corners).toEqual(["10px", "10px", "10px", "10px"]);
  }
});

test("fitted to what it shows, is as tall as that up to its usual height, past which what it shows scrolls", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  await installBrowserDefaults(page);
  // What the dialog shows, scrolling itself as an owner's body does.
  const shows = (height) =>
    `<div class="probe-scroll" style="min-height: 0; overflow: auto"><div style="height: ${height}px"></div></div>`;
  const measure = (dialog) =>
    dialog.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const scroll = element.getRootNode().host.querySelector(".probe-scroll");
      const scrollBox = scroll.getBoundingClientRect();
      return {
        top: box.top,
        bottom: innerHeight - box.bottom,
        sides: [box.left, innerWidth - box.right],
        height: box.height,
        borders: parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth),
        header: element.querySelector("header").getBoundingClientRect().height,
        scrollEndInside: scrollBox.bottom <= box.bottom - parseFloat(style.borderBottomWidth) + 0.5,
        scrollRange: scroll.scrollHeight - scroll.clientHeight,
      };
    });
  const usual = await measure(await openContentDialog(page, { content: shows(120) }));
  const short = await measure(await openContentDialog(page, { fitContent: true, content: shows(120) }));
  const tall = await measure(await openContentDialog(page, { fitContent: true, content: shows(4000) }));

  expect(short.height).toBeCloseTo(short.borders + short.header + 120, 1);
  expect(short.height).toBeLessThan(usual.height);
  expect(short.scrollRange).toBe(0);
  if (testInfo.project.name === "phone") {
    expect(short.sides).toEqual([0, 0]);
    expect(short.bottom).toBe(0);
  } else {
    expect(short.top).toBeCloseTo(short.bottom, 0);
  }

  expect(tall.height).toBeCloseTo(usual.height, 1);
  expect(tall.top).toBeCloseTo(usual.top, 1);
  expect(tall.scrollEndInside).toBe(true);
  expect(tall.scrollRange).toBeGreaterThan(0);
});

test("has one header height for a title alone and one for a title with its line", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installBrowserDefaults(page);
  const headerHeight = async (options) => {
    const dialog = await openContentDialog(page, options);
    return dialog.locator("header").evaluate((header) => header.getBoundingClientRect().height);
  };
  const short = await headerHeight({ heading: "Output" });
  const long = await headerHeight({ heading: "A title much longer than the dialog is wide ".repeat(4) });
  const withLine = await headerHeight({ heading: "Output", subheading: "Completed" });
  const withLongLine = await headerHeight({ heading: "Output", subheading: "src/a/long/path/".repeat(20) });

  expect(long).toBe(short);
  expect(withLongLine).toBe(withLine);
  expect(withLine).toBeGreaterThan(short);
});

test("draws its close button as far from the end as its title from the start", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installBrowserDefaults(page);
  const dialog = await openContentDialog(page, { subheading: "Completed" });
  const insets = await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const frame = getComputedStyle(element);
    const button = element.querySelector(".content-dialog-close");
    // At rest: focused, it draws its square even where it otherwise draws its
    // icon alone.
    button.blur();
    const buttonBox = button.getBoundingClientRect();
    // The square the button draws, or its icon where it draws none.
    const surface = getComputedStyle(button, "::before");
    const drawnRight =
      surface.borderTopColor === "rgba(0, 0, 0, 0)"
        ? button.querySelector("svg").getBoundingClientRect().right
        : buttonBox.right - parseFloat(surface.right);
    return {
      title: element.querySelector("h2").getBoundingClientRect().left - box.left - parseFloat(frame.borderLeftWidth),
      close: box.right - parseFloat(frame.borderRightWidth) - drawnRight,
    };
  });
  expect(insets.close).toBeCloseTo(insets.title, 1);
});

test("closes through one path after its leaving motion and gives the focus back", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installBrowserDefaults(page);
  const opener = page.locator("#content-dialog-probe > button");
  const closes = [
    (dialog) => dialog.getByRole("button", { name: "Close output" }).click(),
    () => page.keyboard.press("Escape"),
    // A press outside the window, where the browser closes it.
    () => page.mouse.click(4, 4),
  ];

  for (const close of closes) {
    const dialog = await openContentDialog(page);
    await recordClosing(dialog);
    await close(dialog);
    await expect(dialog).not.toHaveAttribute("open");
    expect(await dialog.evaluate((element) => element.closingSteps)).toEqual([
      "data-leaving added",
      "data-leaving removed",
      "open removed",
    ]);
    await expect(opener).toBeFocused();
  }
});

// Records the order in which the dialog's leaving mark and `open` change, so
// a close is seen to follow the leaving motion however briefly the mark stays.
async function recordClosing(dialog) {
  await dialog.evaluate((element) => {
    element.closingSteps = [];
    new MutationObserver((records) => {
      for (const { attributeName, oldValue } of records) {
        element.closingSteps.push(`${attributeName} ${oldValue === null ? "added" : "removed"}`);
      }
    }).observe(element, { attributeFilter: ["open", "data-leaving"], attributeOldValue: true });
  });
}

test("leaves no content dialog open when going back moves the page", { tag: "@server-steady" }, async ({ page }) => {
  await installBrowserDefaults(page);
  await installManualDefaults(page, "light");
  await installManualTasks(page);
  await installManualRepository(page);
  await page.goto(`/tasks/${MANUAL_TASKS.darkTheme.threadId}`);
  await page.getByRole("button", { name: "Working Tree" }).first().click();
  await expect(page).toHaveURL(/\/review$/);
  await page.getByRole("button", { name: "Conversation" }).first().click();
  const currentPlan = page.locator("caffold-task-current-plan");
  await currentPlan.getByRole("button", { name: "Open checklist: 5 of 5 complete" }).click();
  const dialog = currentPlan.locator("caffold-current-plan-document-dialog caffold-task-content-dialog > dialog");
  await expect(dialog).toHaveAttribute("open", "");

  await page.goBack();
  await expect(page).toHaveURL(/\/review$/);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const open = [];
        const walk = (root) => {
          for (const element of root.querySelectorAll("*")) {
            if (element.localName === "dialog" && element.open) open.push(element);
            if (element.shadowRoot) walk(element.shadowRoot);
          }
        };
        walk(document);
        return open.length;
      }),
    )
    .toBe(0);
});
