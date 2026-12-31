import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { importPageModule } from "./support/page-modules.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

async function placePhrases(page) {
  await page.goto("/");
  await expect(page.locator("caffold-task-workspace-navigation")).toBeVisible();
  await importPageModule(page, "/assets/components/loading-text.js");
  await page.evaluate(() => {
    const delayed = document.createElement("caffold-loading-text");
    delayed.id = "delayed-phrase";
    delayed.textContent = "Loading files...";
    const immediate = document.createElement("caffold-loading-text");
    immediate.id = "immediate-phrase";
    immediate.setAttribute("immediate", "");
    immediate.textContent = "Loading...";
    document.body.append(delayed, immediate);
  });
}

function presentation(locator) {
  return locator.evaluate((element) => {
    const highlight = element.shadowRoot.querySelector(".highlight");
    const words = element.shadowRoot.querySelector("slot");
    const animation = (target) => {
      const style = getComputedStyle(target);
      return {
        name: style.animationName,
        duration: style.animationDuration,
        delay: style.animationDelay,
        fillMode: style.animationFillMode,
        iterationCount: style.animationIterationCount,
      };
    };
    return {
      role: element.getAttribute("role"),
      enter: animation(element),
      sweep: animation(highlight),
      hold: animation(words),
      mask: getComputedStyle(highlight).maskImage,
      color: getComputedStyle(words).color,
    };
  });
}

// The theme tokens resolved to the color strings computed styles report.
function themeColors(page) {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    document.body.append(probe);
    const resolve = (token) => {
      probe.style.color = `var(${token})`;
      return getComputedStyle(probe).color;
    };
    const colors = { muted: resolve("--muted"), text: resolve("--text") };
    probe.remove();
    return colors;
  });
}

test("waits 180 ms, fades in, and runs a highlight across words in the theme's text color", { tag: "@server-steady" }, async ({
  page,
}) => {
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await placePhrases(page);
    const colors = await themeColors(page);

    const delayed = await presentation(page.locator("#delayed-phrase"));
    expect(delayed).toMatchObject({
      role: "status",
      enter: {
        name: "caffold-loading-text-enter",
        duration: "0.15s",
        delay: "0.18s",
        fillMode: "backwards",
        iterationCount: "1",
      },
      sweep: {
        name: "caffold-loading-text-sweep",
        duration: "1.8s",
        delay: "0.18s",
        iterationCount: "infinite",
      },
      color: colors.text,
    });
    expect(delayed.mask).toContain("linear-gradient");

    const immediate = await presentation(page.locator("#immediate-phrase"));
    expect(immediate).toMatchObject({
      role: "status",
      enter: { name: "none" },
      sweep: { name: "caffold-loading-text-sweep", delay: "0s", iterationCount: "infinite" },
    });
  }
});

test("moves the highlight across words that stay where they are", { tag: "@server-steady" }, async ({ page }) => {
  await placePhrases(page);
  const moments = await page.locator("#delayed-phrase").evaluate((element) => {
    // An owner may let the phrase scroll, as the Bot board does.
    element.style.overflow = "auto";
    const highlight = element.shadowRoot.querySelector(".highlight");
    const words = document.createRange();
    words.selectNodeContents(element);
    const animations = element.shadowRoot.getAnimations();
    const start = (target) => target.getBoundingClientRect().left - element.getBoundingClientRect().left;
    return [0, 600, 1_200, 1_799].map((time) => {
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = animation.effect.getTiming().delay + time;
      }
      return { words: start(words), highlight: start(highlight), scrolls: element.scrollWidth > element.clientWidth };
    });
  });

  for (const moment of moments) {
    expect(moment.words).toBeCloseTo(0, 1);
    expect(moment.scrolls).toBe(false);
  }
  const highlights = moments.map((moment) => moment.highlight);
  expect(highlights).toEqual([...highlights].sort((a, b) => a - b));
  expect(highlights.at(-1) - highlights[0]).toBeGreaterThan(100);
});

test("leaves the page at rest while the highlight moves", { tag: "@server-steady" }, async ({ page }) => {
  await placePhrases(page);
  // Only the phrases are left to draw, and both have come in.
  await page.evaluate(async () => {
    const phrases = [...document.querySelectorAll("body > caffold-loading-text")];
    document.body.replaceChildren(...phrases);
    await Promise.all(phrases.flatMap((phrase) => phrase.getAnimations()).map((enter) => enter.finished));
  });
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Performance.enable");
  const styleUpdates = async () => {
    const { metrics } = await devtools.send("Performance.getMetrics");
    return metrics.find(({ name }) => name === "RecalcStyleCount").value;
  };

  // A highlight the page moved itself would update styles on every frame.
  const before = await styleUpdates();
  await page.waitForTimeout(500);
  expect(await styleUpdates() - before).toBeLessThan(5);
});

test("stays as wide as its words when their size or text changes", { tag: ["@server-steady", "@webkit"] }, async ({ page }) => {
  await placePhrases(page);
  const widths = await page.locator("#immediate-phrase").evaluate((phrase) => {
    const words = document.createRange();
    const measure = () => {
      words.selectNodeContents(phrase);
      return { phrase: phrase.getBoundingClientRect().width, words: words.getBoundingClientRect().width };
    };
    const placed = measure();
    phrase.style.fontSize = "20px";
    const larger = measure();
    phrase.textContent = "Running command";
    return { placed, larger, other: measure() };
  });
  for (const { phrase, words } of Object.values(widths)) {
    expect(Math.abs(phrase - words)).toBeLessThanOrEqual(1);
  }
});

test("adds no lines of its own where its owner keeps line breaks", { tag: "@server-steady" }, async ({ page }) => {
  await placePhrases(page);
  const heights = await page.locator("#immediate-phrase").evaluate((phrase) => {
    const height = () => phrase.getBoundingClientRect().height;
    const plain = height();
    phrase.parentElement.style.whiteSpace = "pre-line";
    return { plain, kept: height() };
  });
  expect(heights.kept).toBe(heights.plain);
});

test("sits on the baseline of the line it is placed in", { tag: ["@server-steady", "@webkit"] }, async ({ page }) => {
  await placePhrases(page);
  const baselines = await page.locator("#immediate-phrase").evaluate((phrase) => {
    const line = document.createElement("p");
    phrase.replaceWith(line);
    line.append("Before ", phrase, " after");
    const baselineIn = (parent) => {
      const probe = document.createElement("span");
      probe.style.cssText = "display: inline-block; width: 0; height: 0;";
      parent.prepend(probe);
      const { bottom } = probe.getBoundingClientRect();
      probe.remove();
      return bottom;
    };
    return { line: baselineIn(line), phrase: baselineIn(phrase) };
  });
  expect(Math.abs(baselines.phrase - baselines.line)).toBeLessThanOrEqual(1);
});

test("waits as long as its owner sets", { tag: "@server-steady" }, async ({ page }) => {
  await placePhrases(page);
  const phrase = page.locator("#delayed-phrase");
  await phrase.evaluate((element) => element.style.setProperty("--loading-text-delay", "0.8s"));
  expect(await presentation(phrase)).toMatchObject({
    enter: { delay: "0.8s" },
    sweep: { delay: "0.8s" },
    hold: { delay: "0.8s" },
  });
});

test("keeps the wait but drops the highlight and fade for reduced motion", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await placePhrases(page);
  const colors = await themeColors(page);
  const still = { sweep: { name: "none" }, hold: { name: "none" }, mask: "none", color: colors.muted };

  const delayed = await presentation(page.locator("#delayed-phrase"));
  expect(delayed).toMatchObject({
    ...still,
    enter: {
      name: "caffold-loading-text-enter",
      duration: "0.001s",
      delay: "0.18s",
      fillMode: "backwards",
    },
  });

  const immediate = await presentation(page.locator("#immediate-phrase"));
  expect(immediate).toMatchObject({ ...still, enter: { name: "none" } });
});
