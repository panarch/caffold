import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "./support/browser-defaults.js";

// One form dialog in the page, opened from a button that takes the focus back
// when it closes. It records the values it closed with and lets a test hold
// it open against Escape.
async function openFormDialog(page, {
  divided = false,
  heading = "Restart Codex runtime?",
  description = ["Wait for running Tasks and tests to finish."],
  body = "",
  holdOpen = false,
} = {}) {
  await page.goto("/");
  await page.evaluate(() => customElements.whenDefined("caffold-form-dialog"));

  await page.evaluate(
    ({ divided, heading, description, body, holdOpen }) => {
      document.querySelector("#form-dialog-probe")?.remove();
      const holder = document.createElement("div");
      holder.id = "form-dialog-probe";
      // Above the app, which fills the page.
      holder.style.cssText = "position: fixed; inset: auto 0 0 auto; z-index: 2147483647";
      const opener = document.createElement("button");
      opener.textContent = "Open";
      const dialog = document.createElement("caffold-form-dialog");
      dialog.heading = heading;
      dialog.divided = divided;
      dialog.keyboardId = "form-dialog-probe";
      dialog.innerHTML = [
        ...description.map((line) => `<p slot="description">${line}</p>`),
        body,
        '<button slot="actions" value="cancel">Cancel</button>',
        '<button slot="actions" value="restart">Restart</button>',
      ].join("");
      dialog.closedWith = [];
      dialog.addEventListener("close", () => dialog.closedWith.push(dialog.returnValue));
      dialog.addEventListener("cancel", (event) => {
        if (holdOpen) event.preventDefault();
      });
      opener.addEventListener("click", () => dialog.show({ opener }));
      holder.append(opener, dialog);
      document.body.append(holder);
    },
    { divided, heading, description, body, holdOpen },
  );

  await page.locator("#form-dialog-probe > button").click();
  const host = page.locator("#form-dialog-probe caffold-form-dialog");
  await expect(nativeDialog(page)).toHaveAttribute("open", "");
  return host;
}

// The native dialog the probe's form dialog draws, beside the dialogs of the
// keyboard presentation inside it.
function nativeDialog(page) {
  return page.locator("#form-dialog-probe caffold-form-dialog > dialog");
}

// The content dialog's header with a title alone, the height a divided form
// dialog's header shares.
async function contentDialogHeaderHeight(page) {
  await page.evaluate(() => customElements.whenDefined("caffold-content-dialog"));
  await page.evaluate(() => {
    const dialog = document.createElement("caffold-content-dialog");
    dialog.heading = "Output";
    dialog.closeLabel = "Close";
    document.body.append(dialog);
    dialog.show();
  });
  const height = await page
    .locator("body > caffold-content-dialog header")
    .evaluate((element) => element.offsetHeight);
  await page.evaluate(() => document.querySelector("body > caffold-content-dialog").remove());
  return height;
}

test("a dialog of fields has the content dialog's header, and a long title wraps it taller rather than losing its end", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installBrowserDefaults(page);
  const header = async (heading) => {
    const host = await openFormDialog(page, { divided: true, heading });
    return host.locator("header").evaluate((element) => {
      const title = element.querySelector("h2");
      return {
        // Its layout height, which the opening motion's scale leaves alone.
        height: element.offsetHeight,
        cut: title.scrollWidth > title.clientWidth,
      };
    });
  };

  const short = await header("Fork task");
  const reference = await contentDialogHeaderHeight(page);
  const long = await header("A title much longer than the dialog is wide ".repeat(3));

  expect(short.height).toBe(reference);
  expect(long.height).toBeGreaterThan(short.height);
  expect(long.cut).toBe(false);
});

test("is 30rem without fields and 34rem with them, every edge one inset", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  await installBrowserDefaults(page);
  for (const divided of [false, true]) {
    const host = await openFormDialog(page, { divided });
    const frame = await nativeDialog(page).evaluate((dialog) => {
      const box = dialog.getBoundingClientRect();
      const border = parseFloat(getComputedStyle(dialog).borderTopWidth);
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const title = dialog.querySelector("h2").getBoundingClientRect();
      const host = dialog.getRootNode().host;
      const description = host.querySelector('[slot="description"]').getBoundingClientRect();
      const buttons = [...host.querySelectorAll('[slot="actions"]')].map((button) => button.getBoundingClientRect());
      return {
        widthRem: box.width / rem,
        viewportMinusWidth: (innerWidth - box.width) / rem,
        insets: {
          title: title.left - box.left - border,
          description: description.left - box.left - border,
          actionsEnd: box.right - border - buttons.at(-1).right,
          actionsBottom: box.bottom - border - buttons.at(-1).bottom,
        },
        // Desktop 1.25rem, a phone 1rem.
        insetRem: (title.left - box.left - border) / rem,
      };
    });
    if (testInfo.project.name === "phone") {
      expect(frame.viewportMinusWidth).toBeCloseTo(1, 2);
      expect(frame.insetRem).toBeCloseTo(1, 2);
    } else {
      expect(frame.widthRem).toBeCloseTo(divided ? 34 : 30, 2);
      expect(frame.insetRem).toBeCloseTo(1.25, 2);
    }
    const { title, description, actionsEnd, actionsBottom } = frame.insets;
    expect(description).toBeCloseTo(title, 1);
    expect(actionsEnd).toBeCloseTo(title, 1);
    if (!divided) expect(actionsBottom).toBeCloseTo(title, 1);
  }
});

test("ignores presses outside both plain and divided dialogs", { tag: ["@desktop", "@foldable", "@webkit"] }, async ({
  page,
  hasTouch,
}) => {
  await installBrowserDefaults(page);
  for (const divided of [false, true]) {
    const host = await openFormDialog(page, { divided });
    if (hasTouch) await page.touchscreen.tap(4, 4);
    else await page.mouse.click(4, 4);
    await expect(nativeDialog(page)).toHaveAttribute("open", "");

    await host.getByRole("button", { name: "Cancel" }).click();
    await expect(host).toHaveJSProperty("closedWith", ["cancel"]);
  }
});

test("returns the button's value, restores focus and lets the owner refuse Escape", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installBrowserDefaults(page);
  const opener = page.locator("#form-dialog-probe > button");
  const closedWith = (host) => host.evaluate((element) => element.closedWith);

  let host = await openFormDialog(page);
  await host.getByRole("button", { name: "Restart" }).click();
  await expect(nativeDialog(page)).not.toHaveAttribute("open");
  await expect.poll(() => closedWith(host)).toEqual(["restart"]);
  await expect(opener).toBeFocused();

  host = await openFormDialog(page);
  await page.keyboard.press("Escape");
  await expect(nativeDialog(page)).not.toHaveAttribute("open");
  await expect.poll(() => closedWith(host)).toEqual([""]);
  await expect(opener).toBeFocused();

  host = await openFormDialog(page, { divided: true, holdOpen: true });
  await page.keyboard.press("Escape");
  await expect(nativeDialog(page)).toHaveAttribute("open", "");
  expect(await closedWith(host)).toEqual([]);
});

test("starts on itself without a focus ring, and only Tab enters its buttons", { tag: ["@server-steady", "@webkit"] }, async ({
  page,
  browserName,
}) => {
  await installBrowserDefaults(page);
  const host = await openFormDialog(page);
  await expect(nativeDialog(page)).toBeFocused();
  await expect(nativeDialog(page)).toHaveCSS("outline-style", "none");

  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await expect(nativeDialog(page)).toHaveAttribute("open", "");
  await expect(host).toHaveJSProperty("closedWith", []);

  // macOS WebKit uses Option+Tab to include buttons in native Tab navigation.
  const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  const cancel = host.getByRole("button", { name: "Cancel" });
  await page.keyboard.press(tab);
  await expect(cancel).toBeFocused();
  expect(await cancel.evaluate((button) => button.matches(":focus-visible"))).toBe(true);
  await page.keyboard.press(tab);
  await expect(host.getByRole("button", { name: "Restart" })).toBeFocused();
});

test("starts on the field marked autofocus, not on the controls before it", { tag: ["@server-steady", "@webkit"] }, async ({
  page,
}) => {
  await installBrowserDefaults(page);
  const host = await openFormDialog(page, {
    divided: true,
    body: '<select aria-label="Agent"><option>Codex</option></select><input aria-label="Name" autofocus>',
  });
  await expect(host.getByRole("textbox", { name: "Name" })).toBeFocused();
});

test("keeps one inset above the first field when there is no description", { tag: ["@server-steady", "@webkit"] }, async ({
  page,
}) => {
  await installBrowserDefaults(page);
  const host = await openFormDialog(page, {
    divided: true,
    description: [],
    body: '<input aria-label="Name">',
  });
  const bounds = await host.locator(".form-dialog-body").boundingBox();
  const field = await host.getByRole("textbox").boundingBox();
  const above = field.y - bounds.y;
  const below = bounds.y + bounds.height - field.y - field.height;
  expect(above).toBeGreaterThan(0);
  expect(Math.abs(above - below)).toBeLessThan(1);

  await host.evaluate((dialog) => {
    const text = document.createElement("p");
    text.slot = "description";
    text.textContent = "Enter a name.";
    dialog.prepend(text);
  });
  const description = host.locator('[slot="description"]');
  await expect(description).toBeVisible();
  await expect(nativeDialog(page)).toHaveAccessibleDescription("Enter a name.");
  await description.evaluate((line) => line.remove());
  await expect(host.locator(".form-dialog-description")).toBeHidden();
});

test("is described by what its description slot holds, and scrolls only its body when the window is short", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installBrowserDefaults(page);
  await page.setViewportSize({ width: 900, height: 360 });
  const host = await openFormDialog(page, {
    divided: true,
    description: ["Copies this Task's conversation.", "Files are not copied."],
    body: Array.from({ length: 20 }, (_, index) => `<p>Field ${index + 1}</p>`).join(""),
  });
  await expect(page.getByRole("dialog", { name: "Restart Codex runtime?" }))
    .toHaveAccessibleDescription("Copies this Task's conversation. Files are not copied.");

  const layout = await nativeDialog(page).evaluate((dialog) => {
    const box = dialog.getBoundingClientRect();
    const body = dialog.querySelector(".form-dialog-body");
    const header = dialog.querySelector("header").getBoundingClientRect();
    const footer = dialog.querySelector("footer").getBoundingClientRect();
    return {
      fits: box.top >= 0 && box.bottom <= innerHeight,
      headerShown: header.top >= box.top && header.bottom <= box.bottom,
      footerShown: footer.top >= box.top && footer.bottom <= box.bottom,
      bodyScrolls: body.scrollHeight > body.clientHeight,
    };
  });
  expect(layout).toEqual({ fits: true, headerShown: true, footerShown: true, bodyScrolls: true });
});
