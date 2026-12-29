import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { clippedName } from "./support/clipped-name.js";
import { importPageModule } from "./support/page-modules.js";
import { focusLook, pointerHovers } from "./support/focus-look.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("components take shared styles as modules and request no stylesheet for them", { tag: "@server-steady" }, async ({ page }) => {
  const requests = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.includes("/component-styles/")) requests.push(pathname);
  });
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace-navigation")).toBeVisible();
  expect(requests).toContain("/assets/component-styles/compact-icon-button.css.js");
  expect(requests.filter((pathname) => !pathname.endsWith(".css.js"))).toEqual([]);
  // Every component takes them in its own root; the document adopts none.
  expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBe(0);
});

test("new consumers declare their own scope, retain local overrides and share one sheet per target", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace-navigation")).toBeVisible();
  const modules = await Promise.all([
    importPageModule(page, "/assets/scoped-style.js"),
    importPageModule(page, "/assets/component-styles/compact-icon-button.css.js"),
  ]);
  await page.evaluate(([{ scopedStyle }, { default: compactIconButton }]) => {
    customElements.define("caffold-style-contract", class extends HTMLElement {
      connectedCallback() {
        if (this.shadowRoot) return;
        const root = this.attachShadow({ mode: "open" });
        root.adoptedStyleSheets = [
          scopedStyle(compactIconButton, ".contract-actions > .contract-button"),
        ];
        root.innerHTML = `<header><div class="contract-actions">
          <button class="contract-button">New consumer</button>
        </div></header><button class="contract-button">Outside the path</button>`;
      }
    });
    document.body.append(
      document.createElement("caffold-style-contract"),
      document.createElement("caffold-style-contract"),
    );
  }, modules);

  const hosts = page.locator("caffold-style-contract");
  const button = hosts.first().locator(".contract-actions > .contract-button");
  await expect(button).toHaveCSS("display", "grid");
  const dimensions = await button.evaluate((element) => {
    const style = getComputedStyle(element);
    return { width: style.width, height: style.height, surface: getComputedStyle(element, "::before").content };
  });
  expect(dimensions.width).toBe(dimensions.height);
  expect(dimensions.surface).toBe('""');
  expect(await hosts.first().locator(":scope > button.contract-button").evaluate(
    (element) => getComputedStyle(element, "::before").content,
  )).toBe("none");
  expect(await hosts.evaluateAll(([first, second]) =>
    first.shadowRoot.adoptedStyleSheets[0] === second.shadowRoot.adoptedStyleSheets[0])).toBe(true);

  // An unlayered rule of the owner's own wins over the shared one.
  await button.focus();
  await expect(button).toBeFocused();
  const focusedSurface = await button.evaluate((element) => getComputedStyle(element, "::before").backgroundColor);
  await hosts.first().evaluate((host) => {
    const own = new CSSStyleSheet();
    own.replaceSync(".contract-button::before { background: rgb(12, 34, 56); }");
    host.shadowRoot.adoptedStyleSheets = [...host.shadowRoot.adoptedStyleSheets, own];
  });
  expect(focusedSurface).not.toBe("rgb(12, 34, 56)");
  await expect.poll(() => button.evaluate((element) => getComputedStyle(element, "::before").backgroundColor)).toBe("rgb(12, 34, 56)");

  await button.evaluate((element) => { element.disabled = true; });
  await expect(button).toHaveCSS("opacity", "0.35");
  expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBe(0);
});

test("a busy spin turns only its owner's busy element and stops for reduced motion", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace-navigation")).toBeVisible();
  const modules = await Promise.all([
    importPageModule(page, "/assets/scoped-style.js"),
    importPageModule(page, "/assets/pages/component-styles/busy-spin.css.js"),
  ]);
  await page.evaluate(([{ scopedStyle }, { default: busySpin }]) => {
    customElements.define("caffold-spin-contract", class extends HTMLElement {
      connectedCallback() {
        if (this.shadowRoot) return;
        const root = this.attachShadow({ mode: "open" });
        root.adoptedStyleSheets = [scopedStyle(busySpin, ".contract-button.is-busy > .contract-icon")];
        root.innerHTML = `
          <button class="contract-button is-busy" data-contract="busy"><span class="contract-icon"></span></button>
          <button class="contract-button" data-contract="idle"><span class="contract-icon"></span></button>
        `;
      }
    });
    const other = document.createElement("caffold-unregistered-spin");
    other.innerHTML = `<button class="contract-button is-busy"><span class="contract-icon"></span></button>`;
    document.body.append(document.createElement("caffold-spin-contract"), other);
  }, modules);

  const busy = page.locator('caffold-spin-contract [data-contract="busy"] > .contract-icon');
  const idle = page.locator('caffold-spin-contract [data-contract="idle"] > .contract-icon');
  const otherOwner = page.locator("caffold-unregistered-spin .contract-icon");
  await expect(busy).toHaveCSS("animation-name", "caffold-busy-spin");
  await expect(busy).toHaveCSS("animation-duration", "0.8s");
  await expect(busy).toHaveCSS("animation-timing-function", "linear");
  await expect(busy).toHaveCSS("animation-iteration-count", "infinite");
  await expect(idle).toHaveCSS("animation-name", "none");
  await expect(otherOwner).toHaveCSS("animation-name", "none");

  // An owner's own start delay stays on top of the shared turn.
  await busy.evaluate((icon) => { icon.style.animationDelay = "-300ms"; });
  await expect(busy).toHaveCSS("animation-delay", "-0.3s");
  await expect(busy).toHaveCSS("animation-name", "caffold-busy-spin");

  await idle.evaluate((icon) => icon.parentElement.classList.add("is-busy"));
  await busy.evaluate((icon) => icon.parentElement.classList.remove("is-busy"));
  await expect(idle).toHaveCSS("animation-name", "caffold-busy-spin");
  await expect(busy).toHaveCSS("animation-name", "none");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(idle).toHaveCSS("animation-name", "none");
});

for (const [locale, side] of [["en", "left"], ["ar", "right"]]) {
  test(`a clipped name starts from the ${side} in ${locale} and keeps its beginning in view, whichever way it reads`, { tag: ["@server-steady", "@webkit"] }, async ({ page }) => {
    // Startup reads the host language more than once, so every answer names the one under test.
    await page.route("**/api/server/settings", (route) => route.fulfill({
      json: { name: "Caffold", icon: "default", icons: [], displayLocale: locale },
    }));
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.locator("caffold-task-workspace-navigation")).toBeVisible();
    const modules = await Promise.all([
      importPageModule(page, "/assets/scoped-style.js"),
      importPageModule(page, "/assets/pages/(task-workspace)/component-styles/clipped-name.css.js"),
    ]);
    await page.evaluate(([{ scopedStyle }, { default: clippedName }]) => {
      const host = document.createElement("div");
      host.style = "position: fixed; inset: 0 auto auto 0; width: 200px";
      const root = host.attachShadow({ mode: "open" });
      root.adoptedStyleSheets = [scopedStyle(clippedName, ".contract-name")];
      root.innerHTML = ["나침반", "محادثة", "아주 긴 이름의 대화 상대 ".repeat(5), "محادثة يومية طويلة ".repeat(5)]
        .map((name) => `<bdi class="contract-name">${name}</bdi>`)
        .join("");
      host.id = "contract-names";
      document.body.append(host);
    }, modules);

    const names = page.locator("#contract-names .contract-name");
    for (const short of [names.nth(0), names.nth(1)]) {
      expect(await clippedName(short), locale).toEqual({ cut: false, startsInView: true });
      expect(await short.evaluate((element, edge) => {
        const text = document.createRange();
        text.selectNodeContents(element);
        return text.getBoundingClientRect()[edge] - element.getBoundingClientRect()[edge];
      }, side), locale).toBeCloseTo(0, 0);
    }
    for (const long of [names.nth(2), names.nth(3)]) {
      expect(await clippedName(long), locale).toEqual({ cut: true, startsInView: true });
    }
  });
}

test("a compact icon button draws its icon alone on a phone and its square again on focus and in wider windows", { tag: "@phone" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  const modules = await Promise.all([
    importPageModule(page, "/assets/scoped-style.js"),
    importPageModule(page, "/assets/component-styles/compact-icon-button.css.js"),
  ]);
  await page.evaluate(([{ scopedStyle }, { default: compactIconButton }]) => {
    customElements.define("caffold-phone-square-contract", class extends HTMLElement {
      connectedCallback() {
        if (this.shadowRoot) return;
        const root = this.attachShadow({ mode: "open" });
        root.adoptedStyleSheets = [scopedStyle(compactIconButton, ".contract-button")];
        root.innerHTML = '<button class="contract-button">Icon</button>';
      }
    });
    document.body.append(document.createElement("caffold-phone-square-contract"));
  }, modules);

  const button = page.locator("caffold-phone-square-contract .contract-button");
  const square = () =>
    button.evaluate((element) => {
      const surface = getComputedStyle(element, "::before");
      return { border: surface.borderTopColor, background: surface.backgroundColor, outline: surface.outlineStyle };
    });
  const transparent = { border: "rgba(0, 0, 0, 0)", background: "rgba(0, 0, 0, 0)", outline: "none" };

  await expect.poll(square).toEqual(transparent);

  await button.focus();
  await page.keyboard.press("Shift");
  const focused = await square();
  expect(focused.outline).toBe("solid");
  expect(focused.background).not.toBe(transparent.background);

  await button.blur();
  await page.setViewportSize({ width: 600, height: 844 });
  const wide = await square();
  expect(wide.background).not.toBe(transparent.background);
});

test("pagination keeps its compact surface, disabled appearance and native activation", { tag: "@all-viewports" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  await page.evaluate(() => customElements.whenDefined("caffold-pagination"));
  await page.evaluate(() => {
    const pagination = document.createElement("caffold-pagination");
    pagination.setAttribute("page", "1");
    pagination.setAttribute("total-pages", "3");
    pagination.setAttribute("has-next", "");
    pagination.addEventListener("caffold:change-page", (event) => {
      pagination.dataset.selectedPage = event.detail.page;
    });
    document.body.append(pagination);
  });

  const pagination = page.locator("caffold-pagination");
  const first = pagination.getByRole("button", { name: "First page" });
  const next = pagination.getByRole("button", { name: "Next page" });
  await expect(first).toBeDisabled();
  await expect(first).toHaveCSS("opacity", "0.55");
  await expect(first).toHaveCSS("cursor", "default");
  await expect(next).toHaveCSS("margin-top", "0px");

  const metrics = await next.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const root = getComputedStyle(document.documentElement);
    const surface = getComputedStyle(element, "::before");
    return {
      width: box.width, height: box.height,
      visual: box.height - parseFloat(surface.top) - parseFloat(surface.bottom),
      expectedVisual: parseFloat(root.fontSize) * 1.875,
      floor: parseFloat(root.getPropertyValue("--interface-target-floor")),
      border: surface.borderTopWidth,
    };
  });
  expect(metrics.width).toBeCloseTo(metrics.height, 1);
  expect(metrics.height).toBeCloseTo(Math.max(metrics.expectedVisual, metrics.floor), 1);
  expect(metrics.visual).toBeCloseTo(metrics.expectedVisual, 1);
  expect(metrics.border).toBe("1px");

  await next.focus();
  await next.press("Enter");
  await expect(pagination).toHaveAttribute("data-selected-page", "2");
});

test("pagination draws into shadow roots its styles stay inside and the document's styles do not enter", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  await page.evaluate(() => customElements.whenDefined("caffold-pagination"));
  const result = await page.evaluate(async () => {
    const pagination = document.createElement("caffold-pagination");
    pagination.setAttribute("page", "1");
    pagination.setAttribute("total-pages", "3");
    pagination.setAttribute("has-next", "");
    // Outside the pagination, the classes it styles inside.
    const outside = document.createElement("div");
    outside.innerHTML = `<nav class="pagination-panel"><button class="pagination-button">Outside</button></nav>`;
    document.body.append(pagination, outside);
    await pagination.updateComplete;
    const host = pagination.shadowRoot.querySelector('caffold-pagination-button[kind="next"]');
    await host.updateComplete;
    const next = host.shadowRoot.querySelector(".pagination-button");
    const documentRule = new CSSStyleSheet();
    documentRule.replaceSync(".pagination-button { opacity: 0.25; }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, documentRule];
    const outsideButton = outside.querySelector(".pagination-button");
    return {
      roots: [pagination.shadowRoot?.mode, host.shadowRoot?.mode],
      lightChildren: pagination.childElementCount + host.childElementCount,
      outsidePanel: getComputedStyle(outside.firstElementChild).display,
      outsideSurface: getComputedStyle(outsideButton, "::before").content,
      outsideOpacity: getComputedStyle(outsideButton).opacity,
      insideOpacity: getComputedStyle(next).opacity,
      insideBoxSizing: getComputedStyle(next).boxSizing,
      insideFont: getComputedStyle(next).fontFamily === getComputedStyle(document.body).fontFamily,
      hiddenLabel: getComputedStyle(next.querySelector(".sr-only")).position,
    };
  });
  expect(result).toEqual({
    roots: ["open", "open"],
    lightChildren: 0,
    outsidePanel: "block",
    outsideSurface: "none",
    outsideOpacity: "0.25",
    insideOpacity: "1",
    insideBoxSizing: "border-box",
    insideFont: true,
    hiddenLabel: "absolute",
  });
});

test("a drawn ref keeps its element out of the document and lets go once it is no longer drawn", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  const modules = await Promise.all([
    importPageModule(page, "lit"),
    importPageModule(page, "/assets/components/drawn-refs.js"),
  ]);
  const result = await page.evaluate(([{ html, LitElement, nothing }, { DrawnRef, DrawnRefs, drawn }]) => {
    class DrawnRefProbe extends LitElement {
      static properties = { shown: { attribute: false }, keys: { attribute: false } };
      panel = new DrawnRef(this);
      rows = new DrawnRefs(this);

      constructor() {
        super();
        this.shown = true;
        this.keys = ["a", "b"];
      }

      render() {
        return html`${this.shown ? html`<section ${drawn(this.panel)}></section>` : nothing}
          ${this.keys.map((key) => html`<p ${drawn(this.rows.of(key))}>${key}</p>`)}`;
      }

      draw() {
        this.performUpdate();
      }
    }
    customElements.define("caffold-drawn-ref-probe", DrawnRefProbe);

    const probe = document.createElement("caffold-drawn-ref-probe");
    probe.draw();
    const beforeAttach = [probe.panel.value?.localName, probe.rows.get("b")?.textContent];

    document.body.append(probe);
    probe.remove();
    const afterDetach = [probe.panel.value?.localName, probe.rows.get("a")?.textContent];

    document.body.append(probe);
    probe.shown = false;
    probe.keys = ["a"];
    probe.draw();
    return {
      beforeAttach,
      afterDetach,
      undrawn: [probe.panel.value ?? null, probe.rows.get("b") ?? null, probe.rows.get("a")?.textContent],
    };
  }, modules);
  expect(result).toEqual({
    beforeAttach: ["section", "b"],
    afterDetach: ["section", "a"],
    undrawn: [null, null, "a"],
  });
});

test("pagination offers its enabled page buttons as Action Hints from the page it draws", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  await page.evaluate(() => customElements.whenDefined("caffold-pagination"));
  // Each pull waits for the next frame, as keyboard navigation does, by which
  // Lit has drawn the change.
  const result = await page.evaluate(async () => {
    const pagination = document.createElement("caffold-pagination");
    pagination.setAttribute("page", "1");
    pagination.setAttribute("total-pages", "3");
    pagination.setAttribute("has-next", "");
    document.body.append(pagination);

    const clip = document.body;
    const pull = () => pagination.actionHintScope({
      scopeId: "issues:page",
      actionId: "navigation.page",
      clipRoots: [clip],
    });

    const targets = async () => {
      await new Promise(requestAnimationFrame);
      return pull().targets.map((target) => ({
        id: target.id,
        actionId: target.actionId,
        label: target.label,
        clipped: target.clipRoots.includes(clip),
      }));
    };

    const firstPage = await targets();
    // A change inside any of the shadow roots revalidates.
    const buttons = [...pagination.shadowRoot.querySelectorAll("caffold-pagination-button")];
    const watchesEveryRoot = [pagination, ...buttons].every((owner) =>
      pull().mutationRoots.includes(owner.shadowRoot));

    pagination.setAttribute("has-previous", "");
    pagination.setAttribute("page", "2");
    const secondPage = await targets();
    pagination.setAttribute("total-pages", "1");
    const onePage = await targets();
    return { firstPage, watchesEveryRoot, secondPage, onePage };
  });
  const target = (id, label) => ({ id: `issues:page:page:${id}`, actionId: "navigation.page", label, clipped: true });
  expect(result).toEqual({
    firstPage: [target("next:2", "Next page"), target("last:3", "Last page")],
    watchesEveryRoot: true,
    secondPage: [
      target("first:1", "First page"),
      target("previous:1", "Previous page"),
      target("next:3", "Next page"),
      target("last:3", "Last page"),
    ],
    onePage: [],
  });
});

test("a select draws the native select its owner places in it as a field or as text, and the owner's rules still win", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  const result = await page.evaluate(async () => {
    await import("/assets/components/select.js");
    await customElements.whenDefined("caffold-select");
    const owner = new CSSStyleSheet();
    owner.replaceSync("caffold-select.owned > select { font-size: 14px; }");
    document.adoptedStyleSheets = [owner];

    const place = (text) => {
      const host = document.createElement("caffold-select");
      host.toggleAttribute("text", text);
      host.classList.toggle("owned", !text);
      host.innerHTML = `${text ? '<span slot="label">Base</span>' : ""}<select><option>main</option><option selected>origin/release/2.4</option></select>`;
      document.body.append(host);
      return host;
    };

    const hosts = { field: place(false), text: place(true) };
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    const read = (host) => {
      const select = host.querySelector("select");
      const style = getComputedStyle(select);
      const box = select.getBoundingClientRect();
      const chevron = host.shadowRoot.querySelector(".select-chevron").getBoundingClientRect();
      return {
        appearance: style.appearance,
        fontSize: style.fontSize,
        border: style.borderTopWidth,
        radius: style.borderTopLeftRadius,
        height: Math.round(box.height),
        chevronFromEnd: Math.round(box.right - chevron.right),
        chevronSize: Math.round(chevron.width),
        chevronCentered: Math.abs(box.top + box.height / 2 - (chevron.top + chevron.height / 2)) <= 1,
      };
    };

    const looks = { field: read(hosts.field), text: read(hosts.text) };
    for (const host of Object.values(hosts)) host.remove();
    document.adoptedStyleSheets = [];
    return looks;
  });
  expect(result).toEqual({
    field: { appearance: "none", fontSize: "14px", border: "1px", radius: "5px", height: 32, chevronFromEnd: 10, chevronSize: 14, chevronCentered: true },
    text: { appearance: "none", fontSize: "12px", border: "0px", radius: "4px", height: 30, chevronFromEnd: 4, chevronSize: 14, chevronCentered: true },
  });
});

test("segmented control offers the choices other than the current one as Action Hints", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  await page.evaluate(() => customElements.whenDefined("caffold-segmented-control"));
  // Each pull waits for the next frame, as keyboard navigation does.
  const result = await page.evaluate(async () => {
    const control = document.createElement("caffold-segmented-control");
    document.body.append(control);
    const choices = [
      { value: "changes", label: "Changes", icon: "FileDiff" },
      { value: "file path", label: "Files", icon: "FolderTree" },
    ];

    const targets = async () => {
      await new Promise(requestAnimationFrame);
      return control.actionHintScope({
        scopeId: "review:navigator-axis",
        actionId: "navigation.review.axis",
      }).targets.map((target) => [target.id, target.label]);
    };

    control.setSnapshot({ label: "Review navigator", selected: "changes", choices, actionVerb: "Show" });
    const onChanges = await targets();
    control.setSnapshot({ label: "Review navigator", selected: "file path", choices });
    const onFiles = await targets();
    return { onChanges, onFiles };
  });
  expect(result).toEqual({
    onChanges: [["review:navigator-axis:choice:file%20path", "Show Files"]],
    onFiles: [["review:navigator-axis:choice:changes", "Select Changes"]],
  });
});

test("segmented control rings a choice on keyboard focus, which hover does not", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  await page.evaluate(() => customElements.whenDefined("caffold-segmented-control"));
  await page.evaluate(async () => {
    const control = document.createElement("caffold-segmented-control");
    control.style.cssText = "position: fixed; top: 8rem; left: 50%; z-index: 10;";
    document.body.append(control);
    control.setSnapshot({
      label: "Review navigator",
      selected: "changes",
      choices: [
        { value: "changes", label: "Changes", icon: "FileDiff" },
        { value: "files", label: "Files", icon: "FolderTree" },
      ],
    });
    await control.updateComplete;
  });

  const control = page.locator("body > caffold-segmented-control");
  // The current choice and the other one each have a face of their own.
  for (const name of ["Changes", "Files"]) {
    const choice = control.getByRole("button", { name });
    await page.mouse.move(0, 0);
    await choice.evaluate((element) => element.blur());
    const resting = await focusLook(choice, "span");
    await choice.hover();
    const hovered = await focusLook(choice, "span");
    await page.mouse.move(0, 0);
    await page.keyboard.press("Shift");
    await choice.evaluate((element) => element.focus());
    expect(await choice.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    const focused = await focusLook(choice, "span");
    expect(focused.face.outlineStyle).toBe("solid");
    expect(focused.face.outlineColor).not.toBe(resting.face.outlineColor);
    expect(focused).not.toEqual(hovered);
    if (await pointerHovers(page)) {
      expect(hovered).not.toEqual(resting);
    } else {
      expect(hovered).toEqual(resting);
    }
  }
});

test("segmented control keeps no hover look after a tap", { tag: "@foldable" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  await page.evaluate(() => customElements.whenDefined("caffold-segmented-control"));
  await page.evaluate(async () => {
    const control = document.createElement("caffold-segmented-control");
    control.style.cssText = "position: fixed; top: 8rem; left: 50%; z-index: 10;";
    document.body.append(control);
    control.setSnapshot({
      label: "Review navigator",
      selected: "changes",
      choices: [
        { value: "changes", label: "Changes", icon: "FileDiff" },
        { value: "files", label: "Files", icon: "FolderTree" },
      ],
    });
    await control.updateComplete;
  });

  const choice = page.locator("body > caffold-segmented-control").getByRole("button", { name: "Changes" });
  const resting = await focusLook(choice, "span");
  await choice.tap();
  // The tapped choice keeps :hover, which a touch screen does not draw.
  expect(await choice.evaluate((element) => element.matches(":hover"))).toBe(true);
  expect(await focusLook(choice, "span")).toEqual(resting);
});

test("segmented control keeps its button rule inside its shadow root and the document's button rules out", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  await page.evaluate(() => customElements.whenDefined("caffold-segmented-control"));
  const result = await page.evaluate(async () => {
    const control = document.createElement("caffold-segmented-control");
    // Outside the control, the element its stylesheet styles inside by name.
    const outside = document.createElement("button");
    outside.textContent = "Outside";
    document.body.append(control, outside);
    control.setSnapshot({
      label: "Review navigator",
      selected: "changes",
      choices: [
        { value: "changes", label: "Changes", icon: "FileDiff" },
        { value: "files", label: "Files", icon: "FolderTree" },
      ],
    });
    await control.updateComplete;
    const inside = control.shadowRoot.querySelector("button");
    const documentRule = new CSSStyleSheet();
    documentRule.replaceSync("button { opacity: 0.25; }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, documentRule];
    return {
      root: control.shadowRoot?.mode,
      lightChildren: control.childElementCount,
      outside: [getComputedStyle(outside).display, getComputedStyle(outside).cursor],
      outsideOpacity: getComputedStyle(outside).opacity,
      inside: [getComputedStyle(inside).display, getComputedStyle(inside).cursor],
      insideOpacity: getComputedStyle(inside).opacity,
    };
  });
  expect(result).toEqual({
    root: "open",
    lightChildren: 0,
    outside: ["inline-block", "default"],
    outsideOpacity: "0.25",
    inside: ["grid", "pointer"],
    insideOpacity: "1",
  });
});

test("segmented control draws each choice's icon before its label, and the icon alone where its placement hides labels", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  await page.evaluate(() => customElements.whenDefined("caffold-segmented-control"));
  await page.evaluate(async () => {
    const control = document.createElement("caffold-segmented-control");
    control.style.cssText = "position: fixed; top: 8rem; left: 2rem; z-index: 10;";
    document.body.append(control);
    control.setSnapshot({
      label: "Task view",
      selected: "conversation",
      choices: [
        { value: "conversation", label: "Conversation", icon: "MessageSquare" },
        { value: "working", label: "Working Tree", icon: "FileDiff" },
        { value: "branch", label: "Branch", icon: "GitCompare", title: "Compare with main" },
        { value: "unnamed", label: "No icon" },
      ],
    });
    await control.updateComplete;
  });

  const control = page.locator("body > caffold-segmented-control");
  // A choice without an icon is not drawn.
  await expect(control.getByRole("button")).toHaveCount(3);
  await expect(control.getByRole("button", { name: "Conversation" }).locator('svg path[d^="M22 17a2 2"]')).toHaveCount(1);
  await expect(control.getByRole("button", { name: "Working Tree" }).locator('svg path[d="M9 10h6"]')).toHaveCount(1);
  await expect(control.getByRole("button", { name: "Branch" }).locator('svg circle[cx="18"]')).toHaveCount(1);

  const sizes = await page.evaluate(() => {
    const probe = document.createElement("div");
    document.body.append(probe);
    const width = (value) => {
      probe.style.width = value;
      return probe.getBoundingClientRect().width;
    };
    const result = {
      small: width("var(--interface-icon-small-size)"),
      regular: width("var(--interface-icon-size)"),
      target: width("var(--interface-compact-hit-size)"),
    };
    probe.remove();
    return result;
  });

  const choices = () =>
    control.evaluate((host) =>
      [...host.shadowRoot.querySelectorAll("button")].map((button) => {
        const icon = button.querySelector(".segmented-choice-icon").getBoundingClientRect();
        const label = button.querySelector(".segmented-choice-label");
        const text = label.getBoundingClientRect();
        const shown = getComputedStyle(label).display !== "none";
        return {
          name: button.getAttribute("aria-label"),
          title: button.title,
          width: button.getBoundingClientRect().width,
          icon: icon.width,
          shown,
          iconBeforeLabel: !shown || icon.right <= text.left,
          centered: !shown || Math.abs(icon.top + icon.height / 2 - (text.top + text.height / 2)) <= 1,
        };
      }),
    );

  const labelled = await choices();
  expect(labelled.map(({ name, title }) => [name, title])).toEqual([
    ["Conversation", "Conversation"],
    ["Working Tree", "Working Tree"],
    ["Branch", "Compare with main"],
  ]);
  for (const choice of labelled) {
    expect(choice).toMatchObject({ icon: sizes.small, shown: true, iconBeforeLabel: true, centered: true });
  }

  await control.evaluate((host) => {
    host.style.setProperty("--segmented-control-label-display", "none");
    host.style.setProperty("--segmented-control-icon-size", "var(--interface-icon-size)");
  });
  const iconsAlone = await choices();
  for (const choice of iconsAlone) {
    expect(choice).toMatchObject({ icon: sizes.regular, shown: false });
    expect(choice.width).toBe(iconsAlone[0].width);
    expect(choice.width).toBeGreaterThanOrEqual(sizes.target);
  }
  // The label still names each choice.
  await expect(control.getByRole("button", { name: "Working Tree", exact: true })).toBeVisible();
});

test("the Settings refresh button turns its icon inside its shadow root and nothing outside it", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace-navigation")).toBeVisible();
  await page.evaluate(() => customElements.whenDefined("caffold-settings-refresh-button"));
  await page.evaluate(() => {
    const button = document.createElement("caffold-settings-refresh-button");
    button.id = "refresh-contract";
    // Outside the button's root, the markup its spin names inside it.
    const outside = document.createElement("div");
    outside.id = "refresh-outside";
    outside.innerHTML = `<button class="is-refreshing"><span><span class="settings-button-icon"></span></span></button>`;
    document.body.append(button, outside);
  });

  const icon = page.locator("#refresh-contract .settings-button-icon");
  const outside = page.locator("#refresh-outside .settings-button-icon");
  await expect(icon).toHaveCSS("animation-name", "none");
  await page.locator("#refresh-contract").evaluate((button) => {
    button.refreshing = true;
  });
  await expect(icon).toHaveCSS("animation-name", "caffold-busy-spin");
  await expect(outside).toHaveCSS("animation-name", "none");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(icon).toHaveCSS("animation-name", "none");
});

test("pagination changes its page in place and leaves the same page untouched", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  await page.evaluate(() => customElements.whenDefined("caffold-pagination"));
  const result = await page.evaluate(async () => {
    const pagination = document.createElement("caffold-pagination");
    pagination.setAttribute("page", "1");
    pagination.setAttribute("total-pages", "3");
    pagination.setAttribute("has-next", "");
    document.body.append(pagination);

    const hosts = () => [...pagination.shadowRoot.querySelectorAll(
      ".pagination-panel > caffold-pagination-button",
    )];

    const rendered = async () => {
      await pagination.updateComplete;
      await Promise.all(hosts().map((host) => host.updateComplete));
    };

    await rendered();
    const buttons = () => hosts().map((host) => host.shadowRoot.querySelector(".pagination-button"));
    const indicator = () => pagination.shadowRoot.querySelector(".pagination-panel > .pagination-indicator");
    const firstButtons = buttons();
    const firstIndicator = indicator();

    const records = [];
    const observer = new MutationObserver((delivered) => records.push(...delivered));
    for (const root of [pagination, pagination.shadowRoot, ...hosts().map((host) => host.shadowRoot)]) {
      observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    }
    const renderedChanges = () => records.splice(0).concat(observer.takeRecords())
      .filter((record) => record.target !== pagination || record.type !== "attributes");

    pagination.setAttribute("page", "1");
    await rendered();
    const samePageRecords = renderedChanges().length;

    pagination.setAttribute("has-previous", "");
    pagination.setAttribute("page", "2");
    await rendered();
    const removedElements = renderedChanges()
      .flatMap((record) => [...record.removedNodes])
      .filter((node) => node.nodeType === Node.ELEMENT_NODE).length;
    observer.disconnect();

    const [first, previous, next] = buttons();
    return {
      samePageRecords,
      removedElements,
      sameButtons: firstButtons.length === 4 && buttons().every((button, index) => button === firstButtons[index]),
      sameIndicator: indicator() === firstIndicator,
      indicator: [indicator().textContent.trim(), indicator().getAttribute("aria-label")],
      enabled: [first.disabled, previous.disabled].map((disabled) => !disabled),
      nextPage: next.dataset.page,
    };
  });
  expect(result).toEqual({
    samePageRecords: 0,
    removedElements: 0,
    sameButtons: true,
    sameIndicator: true,
    indicator: ["2 / 3", "Page 2 of 3"],
    enabled: [true, true],
    nextPage: "3",
  });
});
