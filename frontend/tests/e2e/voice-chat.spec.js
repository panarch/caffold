import { setPageDisplayLocale } from "./support/display-locale.js";
import { actionHintDialog, enterActionHints } from "./support/action-hints.js";
import { waitForDialogMotion } from "./support/dialog-frame.js";
import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { formDialog } from "./support/form-dialog.js";
import { providerStatus } from "./support/provider-list.js";
import {
  captureReviewScreenshot,
  canonicalTaskState,
  installEventSourceMock,
  activeTaskProjection,
  mockAgentModels,
} from "./support/task-fixtures.js";

test.use({ serviceWorkers: "block" });
const botId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d91";
const previous = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d90";
const current = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d99";
const models = [
  ["openai", "gpt-live-1.2", "noeul"],
  ["google", "gemini-live-1", "Puck"],
  ["meta", "muse-realtime-voice-1.0", "jade"],
];
const voices = [
  { id: "noeul", name: "Noeul", language: "ko", gender: "f" },
  { id: "sandeul", name: "Sandeul", language: "ko", gender: "m" },
  { id: "pearl", name: "Pearl", language: "en", gender: "f" },
  { id: "stone", name: "Stone", language: "en", gender: "m" },
];
const text = [
  ["user", "어제 맡긴 두 건 중에 답이 온 게 있어?"],
  ["bot", "문서 봇이 밤에 검토를 마쳤어요. 모바일 화면 검토는 아직 회신을 기다리고 있어요."],
  ["user", "그럼 다시 요청하지 말고 기다리자. 다음엔 첫 화면 얘기 좀 해볼까?"],
  ["bot", "좋아요. 처음에는 연락처를 보여 주고, 통화 기록이 생기면 최근 통화부터 여는 안이었죠."],
  ["user", "응. 키를 지워도 지난 통화는 볼 수 있게 하자."],
].map(([speaker, text], i) => ({ speaker, text, offsetMs: i * 6300 }));

async function setup(page, { key = true, history = true, title = "🧭 나침반" } = {}) {
  await installBrowserDefaults(page);
  await installEventSourceMock(page, { registryKey: "__botSources", autoOpen: true });
  await mockAgentModels(page);
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({ json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ko" } }),
  );
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([]) }),
  );
  const now = Date.now();
  const bot = (title, id, status = "idle") => ({
    botId: id,
    taskId: "task-" + id,
    title,
    ...canonicalTaskState(status),
    unseen: false,
    updatedMs: now,
  });
  const groups = [
    [
      "Caffold",
      [bot(title, botId), bot("📱 모바일 검토", "mobile", "active"), bot("📝 문서 관리", "docs")],
    ],
    ["GlueSQL", [bot("🧊 GlueSQL PM", "sql"), bot("🔎 코드 리뷰", "code")]],
    ["개인", [bot("🌿 일상 기록", "diary")]],
  ].map(([name, bots], i) => ({
    name,
    workspaceId: String(i),
    bots: bots.map((b) => ({ ...b, workspaceId: String(i) })),
  }));
  await page.route(/\/api\/workspaces(?:\?|$)/, (route) => route.fulfill({ json: groups }));
  const config = {
    visible: true,
    previewHashes: { ko: "ko1", en: "en1", ja: "ja1", es: "es1" },
    providers: models.map(([provider, model, defaultVoice]) => ({
      provider,
      models: [model],
      defaultVoice,
      configured: key,
      inputRate: provider === "google" ? 16000 : 24000,
      languages: ["ko", "en", "ja", "es"],
    })),
  };
  await page.route("**/api/voice-chat/settings", (route) => {
    if (route.request().method() === "PUT") {
      const update = route.request().postDataJSON();
      config.visible = update.visible ?? config.visible;
      for (const service of config.providers) {
        if (service.provider === update.save?.provider) service.configured = true;
        if (service.provider === update.remove) service.configured = false;
      }
      return route.fulfill({ json: null });
    }
    return route.fulfill({ json: config });
  });
  await page.route("**/api/bots/*/last-voice", (route) =>
    route.fulfill({ json: { provider: "openai", model: models[0][1], voice: "sandeul" } }),
  );
  await page.route("**/api/voice-chat/voices/*", (route) => route.fulfill({ json: voices }));
  await page.route("**/api/voice-chat/preview", (route) => route.fulfill({ status: 503 }));
  const row = {
    callId: previous,
    botId,
    voiceProvider: "openai",
    voiceModel: "gpt-live-1.2",
    voiceName: "sandeul",
    createdAt: now - 1820000,
    connectedAt: now - 1815000,
    endedAt: now - 1510000,
    result: "completed",
    summary:
      "문서 검토 회신을 확인했습니다. 모바일 검토는 기다리기로 했고 키를 지운 뒤에도 지난 통화를 볼 수 있게 했습니다.",
  };
  let rows = history
    ? [
        row,
        {
          ...row,
          callId: "two",
          botId: "sql",
          createdAt: now - 86400000,
          connectedAt: now - 86396000,
          endedAt: now - 85808000,
          summary: "이번 주에 병합된 변경과 다음 릴리스에서 확인할 항목을 정리했습니다.",
        },
        {
          ...row,
          callId: "three",
          botId: "docs",
          createdAt: now - 115000000,
          connectedAt: null,
          summary: null,
          result: "canceled",
        },
        {
          ...row,
          callId: "four",
          botId: "diary",
          createdAt: now - 269000000,
          connectedAt: null,
          summary: null,
          result: "failed",
          reason: "Voice access denied. (HTTP 403)",
        },
      ]
    : [];
  if (history === "single") rows = [row];
  let active = null;
  let transcript = text;
  await page.route(/\/api\/calls(?:\?|$)/, (route) => {
    if (route.request().method() === "POST") {
      if (rows[0]?.result === "canceled" && rows[0].callId === current) {
        rows[0].callId = "canceled";
      }
      active = {
        callId: current,
        botId,
        status: "connecting",
        progress: "preparing",
        connectedAt: null,
        muted: false,
        paused: false,
      };
      rows.unshift({
        ...row,
        callId: current,
        createdAt: now,
        connectedAt: null,
        endedAt: null,
        result: null,
        summary: null,
      });
      return route.fulfill({ json: { active, owner: "local-owner" } });
    }
    return route.fulfill({ json: { calls: rows, nextCursor: null } });
  });
  await page.route("**/api/calls/*", (route) => {
    const id = route.request().url().split("/").pop();
    if (route.request().method() === "DELETE") {
      rows = rows.filter((row) => row.callId !== id);
      return route.fulfill({ json: null });
    }
    const call = rows.find((r) => r.callId === id);
    return call
      ? route.fulfill({ json: { call, lines: call.connectedAt ? transcript : [] } })
      : route.fulfill({ status: 404, json: {} });
  });
  await page.route("**/api/calls/*/end", async (route) => {
    const result = rows[0].connectedAt ? "completed" : "canceled";
    rows[0] = { ...rows[0], endedAt: Date.now(), result };
    await route.fulfill({ json: null });
    await page.evaluate(({ ended, result }) => {
      window.__voiceSource.emit("voice-chat", { type: "state", ended, active: null, result });
      window.__voiceSource.emit("voice-chat", { type: "history" });
    }, { ended: current, result });
  });
  return {
    previewHashes: config.previewHashes,
    save: (lines) => {
      transcript = lines;
    },
    observe: async () => {
      const connectedAt = Date.now() - 312000;
      active = { callId: current, botId, status: "live", progress: null, connectedAt, muted: false, paused: false };
      rows.unshift({
        ...row,
        callId: current,
        createdAt: connectedAt - 4000,
        connectedAt,
        endedAt: null,
        result: null,
        summary: null,
      });
      await emit(page, { type: "state", active });
      await emit(page, { type: "history" });
    },
    summary: async (summary) => {
      rows[0].summary = summary;
      await emit(page, { type: "history" });
    },
    connect: async () => {
      const connectedAt = Date.now() - 312000;
      rows[0].connectedAt = connectedAt;
      active = { ...active, status: "live", connectedAt, progress: null };
      await emit(page, { type: "state", active });
      for (const [index, line] of text.entries())
        await emit(page, { type: "line", callId: current, line: { ...line, index } });
    },
    fail: async () => {
      rows[0] = {
        ...rows[0],
        endedAt: Date.now(),
        result: "failed",
        reason: "Voice connection interrupted.",
      };
      await emit(page, { type: "state", ended: current, active: null, result: "failed" });
      await emit(page, { type: "history" });
    },
    state: async (patch) => {
      active = { ...active, ...patch };
      await emit(page, { type: "state", active });
    },
  };
}

async function emit(page, payload) {
  await page.evaluate((data) => window.__voiceSource.emit("voice-chat", data), payload);
}

async function shot(page, info, name) {
  await captureReviewScreenshot(page, info, "voice-" + name);
}

test(
  "Voice Chat contacts, model selection, history and deletion",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    await setup(page);
    await page.goto("/bots");
    const navigator = page.locator("caffold-bot-navigator");
    const calendar = navigator.locator(".row.calendar");
    const voice = navigator.getByRole("button", { name: "음성 대화", exact: true });
    await expect(voice).toBeVisible();
    const above = await calendar.boundingBox();
    const below = await voice.boundingBox();
    expect(below.x).toBe(above.x);
    expect(below.height).toBe(above.height);
    expect(below.y).toBeCloseTo(above.y + above.height, 1);
    await voice.click();
    const list = page.locator("caffold-call-list");
    await expect(list.locator("article")).toHaveCount(4);
    const description = list.locator(".list .description");
    await expect(description).toHaveText("지난 통화의 요약과 녹취록을 보거나 같은 봇과 다시 통화할 수 있습니다.");
    const tabs = list.locator("header caffold-segmented-control");
    await expect(tabs).toBeVisible();
    const headingBox = await list.locator("header h2").boundingBox();
    const tabsBox = await tabs.boundingBox();
    expect(tabsBox.y >= headingBox.y + headingBox.height).toBe(info.project.name === "phone");
    const recent = list.locator("article").first();
    const top = await recent.locator(".top").boundingBox();
    const redial = await recent.locator(".tool").boundingBox();
    expect(redial.y + redial.height / 2).toBeCloseTo(top.y + top.height / 2, 0);
    const group = await list.locator(".group").first().boundingBox();
    const intro = await description.boundingBox();
    expect(intro.x).toBe(group.x);
    expect(intro.width).toBe(group.width);
    expect(intro.y + intro.height).toBeLessThan(group.y);
    await shot(page, info, "recent");
    await list.locator(".record").first().click();
    const panel = page.locator("caffold-voice-chat caffold-content-dialog");
    await expect(panel.locator(".lines p")).toHaveCount(5);
    await expect(panel.locator("dialog").first()).toBeVisible();
    await expect(panel.locator("header h2")).toHaveText("음성 대화");
    await expect(panel.locator("header button")).toHaveCount(1);
    await expect(panel.locator(".call-info")).toContainText("나침반");
    const remove = panel.getByRole("button", { name: "삭제" });
    await expect(remove).toHaveText("삭제");
    await expect(remove.locator(".icon")).toBeVisible();
    await shot(page, info, "history");
    await remove.click();
    const confirm = page.locator("caffold-voice-chat caffold-form-dialog[danger]");
    await expect(confirm.locator("dialog").first()).toBeVisible();
    await expect(confirm.locator("button .icon")).toHaveCount(2);
    await shot(page, info, "delete");
    await confirm.getByRole("button", { name: "취소" }).click();
    await expect(remove).toBeFocused();
    await page.keyboard.press("Enter");
    await confirm.getByRole("button", { name: "삭제" }).click();
    await expect(list.locator("article")).toHaveCount(3);
    await expect(panel.locator("dialog").first()).not.toBeVisible();
    await list.getByRole("button", { name: "연락처" }).click();
    await expect(list.locator(".contact")).toHaveCount(6);
    const contacts = list.getByRole("button", { name: "연락처" });
    await expect(contacts).toHaveAttribute("aria-pressed", "true");

    await expect(description).toHaveText("채팅하던 봇과 음성으로 대화를 이어갈 수 있습니다.");
    expect((await list.locator(".group").first().boundingBox()).width).toBe(group.width);
    expect((await description.boundingBox()).x).toBe(group.x);
    const heading = await list.locator("h3 bdi").first().boundingBox();
    const name = await list.locator(".contact bdi").first().boundingBox();
    expect(Math.abs(heading.x - name.x)).toBeLessThan(1);
    const row = await list.locator(".contact").first().boundingBox();
    const next = await list.locator(".contact").nth(1).boundingBox();
    expect(next.height).toBe(row.height);
    const indicator = list.locator(".contact .indicator");
    const phone = await indicator.first().boundingBox();
    const working = await indicator.nth(1).boundingBox();
    expect(working.x).toBe(phone.x);
    expect(working.width).toBe(phone.width);
    await shot(page, info, "contacts");
    await list.locator(".contact").nth(1).click();
    const dial = page.locator("caffold-call-dial");
    await expect(dial.getByRole("button", { name: "통화 시작" })).toBeDisabled();
    await expect(dial.locator("header h2")).toHaveText("통화 걸기");
    await expect(dial.locator('[slot="description"]')).toHaveText("📱 모바일 검토");
    await shot(page, info, "busy");
    await dial.getByRole("button", { name: "취소" }).click();
    await list.locator(".contact").first().click();
    await expect(dial.getByRole("button", { name: "통화 시작" })).toBeEnabled();
    await expect(dial.locator("header h2")).toHaveText("통화 걸기");
    await expect(dial.locator('[slot="description"]')).toHaveText("🧭 나침반");
    await expect(dial.locator(".choice")).toContainText("Sandeul");
    const field = async (selector) => dial.locator(selector).evaluate((el) => ({
      height: el.offsetHeight,
      inset: getComputedStyle(el).paddingInlineStart,
    }));
    expect(await field(".language select")).toEqual(await field(".selectors label:first-child select"));
    await expect(dial.locator("dialog").first()).toBeFocused();
    await expect(dial.locator("dialog").first()).toHaveCSS("outline-style", "none");
    await shot(page, info, "dial");
    if (info.project.name === "desktop") {
      await page.keyboard.press("Tab");
      await expect(dial.locator(".selectors label:first-child select")).toBeFocused();
    }
    await expect(dial.locator(".pick").first()).toBeVisible();
    await expect(dial.locator(".pick").first()).toContainText("Noeul");
    await dial.locator(".language select").selectOption("en");
    await expect(dial.locator(".pick").first()).toContainText("Pearl");
    await expect(dial.locator(".choice")).toContainText("Sandeul");
    await dial.locator(".play").first().click();
    await expect(dial.locator("small")).toHaveText("미리 듣기 실패");
    await dial.locator(".pick").first().click();
    await expect(dial.locator(".choice")).toContainText("Pearl");
    await page.keyboard.press("Escape");
    await expect(dial.locator("dialog").first()).not.toBeVisible();
    await expect(list.locator(".contact").first()).toBeFocused();
    await list.getByRole("button", { name: "설정" }).click();
    const config = page.locator("caffold-settings-voice-chat-page");
    await expect(config.locator("caffold-settings-provider-list .row")).toHaveCount(3);
    await expect(config.getByRole("radio")).toHaveCount(0);
    await expect(providerStatus(config, "openai")).toHaveText("키 저장됨");
    await shot(page, info, "settings");
  },
);

test(
  "Voice Chat keeps full voice descriptions in a scrolling list",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    await setup(page, { history: false });
    const description =
      "35-year-old Lawyer from Seoul, South Korea. Speaks clearly and confidently, with a measured pace and a calm, warm tone.";
    const count = info.project.name === "desktop" ? 2150 : 80;
    const options = Array.from({ length: count }, (_, i) => ({
      id: "advisor-" + i, name: "Authoritative Advisor " + (i + 1),
      language: "ko-KR", gender: i % 2 ? "female" : "male", description,
    }));
    await page.route("**/api/voice-chat/voices/google", (route) => route.fulfill({ json: options }));
    await page.goto("/bots/voice-chat");
    const opener = page.locator("caffold-call-list .contact").first();
    await opener.click();
    const dial = page.locator("caffold-call-dial");
    await expect(dial.locator(".choice")).toContainText("Sandeul");
    await dial.locator(".selectors select").first().selectOption("gemini-live-1");
    const list = dial.locator(".list");
    await expect(list.locator(".description")).toHaveCount(count);
    const second = list.locator(".option").nth(1);
    await second.locator(".pick").click();
    await expect(second.locator(".info")).toContainText("여성");
    await expect(dial.locator(".choice")).toContainText("Advisor 2");
    const dialog = dial.locator("dialog").first();
    await waitForDialogMotion(dialog);
    const size = await dialog.evaluate((d) => {
      const body = d.querySelector(".form-dialog-body");
      return [d.offsetHeight, body.scrollHeight - body.clientHeight,
        Math.min(innerHeight * 0.8, 46 * parseFloat(getComputedStyle(document.documentElement).fontSize))];
    });
    expect(Math.abs(size[0] - size[2])).toBeLessThan(2);
    expect(size[1]).toBeLessThan(2);
    expect(await second.locator(".description").evaluate((el) =>
      el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    )).toBe(true);
    const play = await second.locator(".play").boundingBox();
    const name = await second.locator(".name").boundingBox();
    expect(play.y).toBeCloseTo(name.y, 0);
    await shot(page, info, "gemini");
    await list.locator(".pick").last().click();
    await expect(dial.locator(".choice")).toContainText("Advisor " + count);
    expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
  },
);

test(
  "Voice Chat pins dates, retries automatic pages and deletes only confirmed calls",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    await setup(page);
    const now = await page.evaluate(() => new Date(2026, 1, 8, 13, 22).getTime());
    let rows = Array.from({ length: 53 }, (_, i) => ({
      botId: i % 2 ? "sql" : botId,
      callId: String(i), createdAt: now - (i === 52 ? 86400000 : 60000 * i),
      result: "canceled",
    }));
    const pages = [];
    let fail = true;
    let removed = [];
    await page.route(/\/api\/calls(?:\?|$)/, (route) => {
      const offset = Number(new URL(route.request().url()).searchParams.get("cursor"));
      pages.push(offset);
      if (offset && fail) {
        fail = false;
        return route.fulfill({ status: 500, json: {} });
      }
      return route.fulfill({ json: {
        calls: rows.slice(offset, offset + 50),
        nextCursor: rows.length > offset + 50 ? String(offset + 50) : null,
      } });
    });
    await page.route(/\/api\/calls\/day\?/, (route) => {
      const request = route.request();
      const query = new URL(request.url()).searchParams;
      if (request.method() === "DELETE") {
        removed = request.postDataJSON();
        rows = rows.filter((row) => !removed.includes(row.callId));
        return route.fulfill({ json: null });
      }
      const day = rows.filter((row) => row.result &&
        row.createdAt >= +query.get("from") && row.createdAt < +query.get("to"));
      return route.fulfill({ json: day.map((row) => row.callId) });
    });
    await page.goto("/bots/voice-chat");
    const list = page.locator("caffold-call-list");
    const port = list.locator(".scroll");
    const first = list.locator(".day").first();
    const heading = first.locator("h3");
    const trash = heading.locator("button");
    const confirm = list.locator("caffold-form-dialog[danger]");
    await expect(first.locator("article")).toHaveCount(50);
    await expect(heading).toContainText("52건");
    const time = await page.evaluate((ms) =>
      new Intl.DateTimeFormat("ko", { hour: "numeric", minute: "2-digit", hour12: true }).format(ms),
      now,
    );
    await expect(first.locator(".time").first()).toContainText(time);
    const phone = await first.locator("article .tool").first().boundingBox();
    const button = await trash.boundingBox();
    expect(button.x + button.width / 2).toBeCloseTo(phone.x + phone.width / 2, 0);
    await port.evaluate((el) => { el.scrollTop = 360; });
    await expect.poll(async () => Math.abs((await heading.boundingBox()).y -
      (await port.boundingBox()).y)).toBeLessThan(1);
    await trash.click();
    await expect(confirm.locator("h2")).toContainText("52건");
    await waitForDialogMotion(confirm.locator("dialog").first());
    await shot(page, info, "day");
    await page.keyboard.press("Escape");
    await expect(trash).toBeFocused();
    expect(removed).toEqual([]);
    await port.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await list.getByRole("alert").getByRole("button").click();
    await expect(first.locator("article")).toHaveCount(52);
    await expect(list.locator(".day")).toHaveCount(2);
    expect(pages).toEqual([0, 50, 50]);
    // A different window receives a summary above the reading position.
    const anchor = first.locator("article").nth(48);
    const top = (await anchor.boundingBox()).y;
    rows[0].summary = "다른 창에서 도착한 통화 요약";
    await emit(page, { type: "history" });
    await expect(first.locator(".summary")).toHaveText(rows[0].summary);
    await expect.poll(async () => Math.abs((await anchor.boundingBox()).y - top)).toBeLessThan(1);
    await expect(first.locator("article")).toHaveCount(52);
    await trash.click();
    await expect(confirm.locator("h2")).toContainText("52건");
    rows.unshift({ ...rows[0], callId: "new", createdAt: now + 1000 });
    await confirm.getByRole("button", { name: "삭제" }).click();
    await expect(list.locator("article")).toHaveCount(2);
    expect(removed).toHaveLength(52);
    expect(rows.map((row) => row.callId)).toEqual(["new", "52"]);
    await expect(list.locator(".record").first()).toBeFocused();
    for (const remaining of [1, 0]) {
      await trash.click();
      await expect(confirm.locator("h2")).toContainText("1건");
      await confirm.getByRole("button", { name: "삭제" }).click();
      await expect(list.locator("article")).toHaveCount(remaining);
    }
    await expect(list.getByRole("button", { name: "최근 통화" })).toBeFocused();
  },
);

test(
  "Voice Chat ducks sound for local dictation and respects later manual mute",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    const server = await setup(page, { history: false });
    await silentCall(page);
    await page.addInitScript(() => {
      const setTarget = AudioParam.prototype.setTargetAtTime;
      window.duck = [];
      AudioParam.prototype.setTargetAtTime = function (target, start, time) {
        window.duck.push([target, time]);
        return setTarget.call(this, target, start, time);
      };
    });
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.connect();
    const enabled = () => page.evaluate(() => window.callTrack.enabled);
    await expect.poll(enabled).toBe(true);
    const start = () => page.locator("caffold-voice-chat").evaluate((host) => {
      window.capture = new AbortController();
      host.dispatchEvent(new CustomEvent("caffold:dictation-start", {
        detail: window.capture.signal, bubbles: true, composed: true,
      }));
    });
    await start();
    expect(await enabled()).toBe(false);
    await page.evaluate(() => window.capture.abort());
    expect(await enabled()).toBe(true);
    await start();
    await server.state({ muted: true });
    await expect(page.locator("caffold-voice-chat footer").first()).toContainText("음소거 해제");
    await page.evaluate(() => window.capture.abort());
    expect(await enabled()).toBe(false);
    expect(await page.evaluate(() => window.duck.slice(-2))).toEqual([[0.12, 0.04], [1, 0.04]]);
    await server.state({ muted: false });
    await expect.poll(enabled).toBe(true);
    await server.fail();
  },
);

async function silentCall(page, inputs = ["수화기"]) {
  await page.addInitScript((labels) => {
    // Exercise the real graph quietly. No microphone or speaker is used.
    window.rings = [];
    const start = AudioBufferSourceNode.prototype.start;
    const stop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.loop) {
        this.disconnect();
        window.rings.push(this);
      }
      return start.apply(this, args);
    };
    AudioBufferSourceNode.prototype.stop = function (...args) {
      if (this.loop) this.stopped = true;
      return stop.apply(this, args);
    };
    window.inputs = labels;
    window.tracks = [];
    const devices = new EventTarget();
    devices.enumerateDevices = async () => [
      ...window.inputs.map((label, i) => ({ kind: "audioinput", deviceId: String(i), label })),
      { kind: "audiooutput", deviceId: "other", label: "Other" },
    ];
    devices.getUserMedia = async ({ audio }) => {
      const id = audio.deviceId?.exact ?? "0";
      if (window.failSwitch) throw new DOMException("Unavailable", "NotReadableError");
      if (window.waitForSwitch) await new Promise((resolve) => { window.finishSwitch = resolve; });
      const context = new AudioContext();
      const dest = context.createMediaStreamDestination();
      if (id === "1") {
        // A signal only the replacement input can send to the remote peer.
        const tone = context.createOscillator();
        tone.connect(dest);
        tone.start();
      }
      const stream = dest.stream;
      window.micSource = dest;
      window.callTrack = stream.getAudioTracks()[0];
      window.callTrack.getSettings = () => ({ deviceId: id });
      window.tracks.push(window.callTrack);
      return stream;
    };
    Object.defineProperty(navigator, "mediaDevices", { value: devices });
  }, inputs);
  let connection;
  const peer = {
    connections: 0,
    receivedAudio: false,
    play: async (pcm) => {
      await expect.poll(() => !!connection).toBe(true);
      connection.send(pcm);
    },
  };
  await page.routeWebSocket("**/api/calls/*/socket", (socket) => {
    peer.connections++;
    socket.onMessage((value) => {
      if (value === "local-owner") connection = socket;
      if (Buffer.isBuffer(value) && value.some((byte) => byte !== 0)) peer.receivedAudio = true;
    });
  });
  return peer;
}

test(
  "Voice Chat keeps one call while the viewer opens and closes",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const server = await setup(page, { history: false });
    await silentCall(page);
    await page.goto("/bots/voice-chat");
    const list = page.locator("caffold-call-list");
    await list.locator(".contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    const host = page.locator("caffold-voice-chat");
    const panel = host.locator("caffold-content-dialog");
    const progress = panel.locator(".waiting caffold-loading-text");
    await expect(progress).toHaveText("대화 준비 중");
    await expect(panel.locator("dialog").first()).toHaveCSS("outline-style", "none");
    await expect(panel.locator(".waiting svg")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    const ring = await page.evaluate(() => {
      const buffer = window.rings[0].buffer;
      const samples = buffer.getChannelData(0);
      const rate = buffer.sampleRate;
      // Each 100 ms window falls inside one note, outside its overlap.
      const notes = Array.from({ length: 5 }, (_, i) => {
        const start = Math.round((i * 0.17 + 0.05) * rate);
        let crossings = 0;
        for (let j = start; j < start + rate / 10; j++)
          if (samples[j] <= 0 && samples[j + 1] > 0) crossings++;
        return crossings * 10;
      });
      return { notes, duration: buffer.duration, quiet: samples.slice(rate).every((v) => !v) };
    });
    expect(ring.duration).toBe(3);
    expect(ring.quiet).toBe(true);
    [330, 392, 440, 392, 330].forEach((hz, i) =>
      expect(Math.abs(ring.notes[i] - hz)).toBeLessThanOrEqual(10),
    );
    await shot(page, info, "preparing");
    await server.state({ progress: "connecting" });
    await expect(progress).toHaveText("음성 서비스 연결 중");
    await expect(panel.getByRole("button", { name: "발신 취소" })).toBeEnabled();
    expect(await page.evaluate(() => window.rings.map((s) => !!s.stopped))).toEqual([false]);
    await shot(page, info, "connecting");

    await server.state({ status: "live", connectedAt: Date.now(), progress: "waiting" });
    await expect(progress).toHaveText("첫 응답을 기다리는 중");
    await expect.poll(() => page.evaluate(() => window.callTrack.enabled)).toBe(true);
    await expect(panel.getByRole("button", { name: "통화 종료" })).toBeEnabled();
    expect(await page.evaluate(() => window.rings[0].stopped)).toBe(true);
    await expect(panel.locator("select")).toHaveCount(0);
    await shot(page, info, "waiting");
    await emit(page, { type: "line", callId: current, line: { ...text[0], index: 0 } });
    await expect(panel.locator(".lines p")).toHaveText(text[0].text);
    await expect(progress).toBeVisible();
    await server.connect();
    await expect(progress).toHaveCount(0);
    await expect(panel.locator(".lines p")).toHaveCount(5);
    const footer = panel.locator("footer");
    await expect(footer.locator("button .icon")).toHaveCount(3);
    await expect(footer.getByText("음소거", { exact: true })).toBeVisible();
    await waitForDialogMotion(panel.locator("dialog").first());
    const positions = () => footer.locator("button, .icon").evaluateAll((nodes) =>
      nodes.map((node) => {
        const { x, width } = node.getBoundingClientRect();
        return [Math.round(x), Math.round(width)];
      }),
    );
    const sheet = await panel.locator("dialog").first().boundingBox();
    const { height: viewport } = page.viewportSize();
    const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
    expect(sheet.height).toBeCloseTo(info.project.name === "phone" ? 0.8 * viewport : Math.min(46 * rem, 0.8 * viewport), 0);
    const livePositions = await positions();
    await shot(page, info, "live");
    const height = await page.locator(".task-workspace-surface").evaluate((el) => el.clientHeight);
    await panel.getByRole("button", { name: "닫기" }).click();
    await expect(panel.locator("dialog").first()).not.toBeVisible();
    await expect(host.locator(".bar")).toContainText("통화 중");
    expect(await page.locator(".task-workspace-surface").evaluate((el) => el.clientHeight)).toBe(
      height,
    );

    await host.locator(".bar .info").click();
    await expect(panel.locator("dialog").first()).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.state({ muted: true, paused: true, status: "paused" });
    await expect.poll(() => page.evaluate(() => window.callTrack.enabled)).toBe(false);
    await server.state({ status: "reconnecting" });
    await expect(panel.getByRole("button", { name: "재개" })).toBeDisabled();
    await expect(panel.getByRole("button", { name: "통화 종료" })).toBeEnabled();
    await waitForDialogMotion(panel.locator("dialog").first());
    expect(await positions()).toEqual(livePositions);
    expect(await page.evaluate(() => window.rings.length)).toBe(1);
    await shot(page, info, "reconnecting");
    await server.state({ status: "paused" });
    await expect(panel.getByRole("button", { name: "재개" })).toBeVisible();
    await waitForDialogMotion(panel.locator("dialog").first());
    await expect(footer.getByText("음소거 해제", { exact: true })).toBeVisible();
    expect(await positions()).toEqual(livePositions);
    await shot(page, info, "paused");
    await server.state({ paused: false, status: "live" });
    await expect(panel.getByRole("button", { name: "마이크 음소거 해제" })).toBeVisible();
    await panel.getByRole("button", { name: "통화 종료" }).click();
    await expect(host.locator(".bar")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.callTrack.readyState)).toBe("ended");
    await expect(panel.locator(".meta")).toContainText("gpt-live");
    expect((await panel.locator("dialog").first().boundingBox()).height).toEqual(sheet.height);
    await expect(panel.locator(".lines p")).toHaveCount(5);
  },
);

test(
  "Voice Chat opens its output after microphone access and releases a failed setup",
  { tag: "@server-changes" },
  async ({ page }) => {
    await setup(page, { history: false });
    const peer = await silentCall(page);
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    const dial = page.locator("caffold-call-dial");
    const start = dial.getByRole("button", { name: "통화 시작" });
    await page.evaluate(() => {
      window.order = [];
      const getMic = navigator.mediaDevices.getUserMedia;
      navigator.mediaDevices.getUserMedia = async (options) => {
        const stream = await getMic(options);
        window.order.push("mic");
        return stream;
      };
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (this instanceof HTMLAudioElement && this.srcObject instanceof MediaStream) {
          window.order.push("output");
          window.speaker = this;
          this.muted = true;
        }
        return play.call(this);
      };
      window.failSwitch = true;
    });
    await start.click();
    await expect(dial.getByRole("alert")).toBeVisible();
    await expect(start).toBeEnabled();
    expect(await page.evaluate(() => window.order)).toEqual([]);
    await page.evaluate(() => {
      window.failSwitch = false;
      AudioWorklet.prototype.addModule = async () => { throw new Error("Setup failed"); };
    });
    await start.click();
    await expect.poll(() => page.evaluate(() => window.callTrack?.readyState)).toBe("ended");
    expect(await page.evaluate(() => [
      window.order, window.speaker.srcObject, window.rings.length,
    ])).toEqual([["mic", "output"], null, 0]);
    expect(peer.connections).toBe(0);
    await page.evaluate(() => window.micSource.context.close());
  },
);

async function controlPictures(page, readLabels = false) {
  // Only the system window is simulated. Chrome still plays the canvas stream.
  await page.addInitScript((readLabels) => {
    Object.defineProperty(document, "pictureInPictureEnabled", { value: true });
    Object.defineProperty(document, "pictureInPictureElement", { writable: true, value: null });
    window.pictures = [];
    const capture = HTMLCanvasElement.prototype.captureStream;
    HTMLCanvasElement.prototype.captureStream = function (...args) {
      window.callCanvas = this;
      if (readLabels) {
        const frame = this.getContext("2d");
        const fill = frame.fillText;
        window.pictureLines = [];
        frame.fillText = function (text, x, ...args) {
          window.pictureLines.push({ text, x: x * this.getTransform().a, align: this.textAlign });
          if (window.pictureLines.length === 2) frame.fillText = fill;
          return fill.call(this, text, x, ...args);
        };
      }
      return capture.apply(this, args);
    };
    HTMLVideoElement.prototype.requestPictureInPicture = function () {
      return new Promise((resolve, reject) => {
        window.pictures.push({
          video: this,
          stream: this.srcObject,
          show: () => {
            document.pictureInPictureElement = this;
            resolve({});
          },
          deny: () => reject(new DOMException("Blocked", "NotAllowedError")),
          skip: () => resolve({}),
        });
      });
    };
    document.exitPictureInPicture = async () => {
      const video = document.pictureInPictureElement;
      document.pictureInPictureElement = null;
      video.dispatchEvent(new Event("leavepictureinpicture"));
    };
  }, readLabels);
}

for (const [label, title, expected] of [
  ["a complete name", "🎙️ 라이브 보이스 기획과 모바일 화면 검토"],
  ["a shortened name", "👩🏽‍💻".repeat(32), /^(?:👩🏽‍💻)+…$/u],
]) {
  test(
    `Voice Chat centers ${label} in the 16:9 Picture-in-Picture video`,
    { tag: "@server-changes" },
    async ({ page }) => {
      const server = await setup(page, { history: false, title });
      await silentCall(page);
      await controlPictures(page, true);
      await page.goto("/bots/voice-chat");
      await page.locator("caffold-call-list .contact").first().click();
      await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
      const panel = page.locator("caffold-voice-chat caffold-content-dialog");
      await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
      await server.connect();
      await panel.getByRole("button", { name: /PiP/ }).click();
      await expect.poll(() => page.evaluate(() => window.pictures.length)).toBe(1);
      const { width, height, lines } = await page.evaluate(() => {
        const { video, show } = window.pictures[0];
        show();
        return { width: video.videoWidth, height: video.videoHeight, lines: window.pictureLines };
      });
      expect(width / height).toBe(16 / 9);
      expect(lines[0].text).toMatch(expected ?? title);
      expect(lines[1].text).toContain("통화 중");
      for (const line of lines) {
        expect(line.align).toBe("center");
        expect(line.x).toBe(width / 2);
      }
      await panel.getByRole("button", { name: "통화 종료" }).click();
      await expect.poll(() => page.evaluate(() => window.callTrack.readyState)).toBe("ended");
      expect(await page.evaluate(() => document.pictureInPictureElement)).toBeNull();
      await page.evaluate(() => window.micSource.context.close());
    },
  );
}

for (const [locale, length, title, drawn] of [
  ["ar", "short", "☕ 일상 대화", /^\u2068☕ 일상 대화\u2069$/u],
  ["ar", "long", "☕ 일상 대화와 주말 계획 ".repeat(8), /^\u2068☕ 일상 대화와 .+…\u2069$/u],
  ["en", "short", "☕ محادثة يومية", /^\u2068☕ محادثة يومية\u2069$/u],
]) {
  test(
    `Voice Chat draws a ${length} name in its own reading order in Picture-in-Picture for the ${locale} interface`,
    { tag: "@server-changes" },
    async ({ page }) => {
      const server = await setup(page, { history: false, title });
      await silentCall(page);
      await controlPictures(page, true);
      await page.goto("/bots/voice-chat");
      await page.locator("caffold-call-list .contact").first().click();
      await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
      await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
      await server.connect();
      await setPageDisplayLocale(page, locale);

      await page.locator("caffold-voice-chat .call-info .button").click();
      await expect.poll(() => page.evaluate(() => window.pictures.length)).toBe(1);
      expect(await page.evaluate(() => window.pictureLines[0].text)).toMatch(drawn);
    },
  );
}

test(
  "Voice Chat separates incoming speech and outgoing mic level in the call bar and Picture-in-Picture",
  { tag: "@server-changes" },
  async ({ page }, info) => {
    const server = await setup(page, { history: false });
    const peer = await silentCall(page, ["수화기", "스피커폰"]);
    await controlPictures(page);
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    const host = page.locator("caffold-voice-chat");
    const panel = host.locator("caffold-content-dialog");
    const button = panel.getByRole("button", { name: /PiP/ });
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await expect(button).toHaveCount(0);
    await server.connect();
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await waitForDialogMotion(panel.locator("dialog").first());
    await panel.locator("footer button").first().focus();
    await page.keyboard.press("f");
    const hint = actionHintDialog(page).getByRole("button", { name: / — 작은 창으로 보기/ });
    await expect(hint).toBeVisible();
    await page.keyboard.type((await hint.getAttribute("data-action-hint-code")).toLowerCase());
    await expect.poll(() => page.evaluate(() => window.pictures.length)).toBe(1);
    await expect(button).toBeDisabled();
    await page.evaluate(() => window.pictures[0].show());
    await expect(button).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate(() => window.pictures[0].stream.getTracks().map((t) => t.kind))).toEqual(["video"]);

    await expect(button).toHaveText("작은 창");
    const mic = host.locator(".bar .mic");
    const meter = host.locator(".bar caffold-voice-level-meter");
    const color = () => mic.evaluate((el) => getComputedStyle(el).color);
    const idle = await color();
    const region = (x) => page.evaluate((x) => {
      const ctx = window.callCanvas.getContext("2d");
      const data = ctx.getImageData(x * 3, 112 * 3, 54, 54).data;
      return data.reduce((sum, byte, i) => sum + (i % 4 === 0 ? byte : 0), 0);
    }, x);
    const wave = () => region(126);
    const microphone = () => region(189);
    const quiet = await wave();
    const inactive = await microphone();
    const signal = Int16Array.from({ length: 48000 }, (_, i) => Math.sin(i / 12) * 6500);
    await peer.play(Buffer.from(signal.buffer));
    await expect.poll(() => meter.evaluate((el) => el.level)).toBeGreaterThan(0);
    await expect.poll(wave).not.toBe(quiet);
    expect(await color()).toEqual(idle);
    expect(await microphone()).toEqual(inactive);
    await panel.getByRole("combobox").selectOption("1");
    await expect.poll(() => peer.receivedAudio).toBe(true);
    await expect.poll(color).not.toBe(idle);
    await expect.poll(microphone).not.toEqual(inactive);
    await peer.play(Buffer.from(signal.buffer));
    await expect.poll(wave).not.toBe(quiet);
    await info.attach("PiP", {
      body: Buffer.from(await page.evaluate(() => window.callCanvas.toDataURL().split(",")[1]), "base64"),
      contentType: "image/png",
    });
    await expect.poll(wave).toEqual(quiet);
    expect(await color()).not.toEqual(idle);
    for (const [locale, label] of [["ar", "نافذة ضمن النافذة"], ["en", "Picture-in-Picture"], ["ko", "작은 창으로 보기 (PiP)"]]) {
      await setPageDisplayLocale(page, locale);
      const control = panel.getByRole("button", { name: label, exact: true });
      await expect(control).toHaveAttribute("title", label);
      await expect(control).toHaveAttribute("aria-pressed", "true");
    }
    expect(await page.evaluate(() => window.pictures.length)).toBe(1);
    await panel.getByRole("button", { name: "닫기" }).click();
    await expect(panel.locator(".lines p")).toHaveCount(0);
    expect(await page.evaluate(() => document.pictureInPictureElement === window.pictures[0].video)).toBe(true);
    await host.locator(".bar .info").click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await server.state({ muted: true });
    await expect.poll(() => page.evaluate(() => window.callTrack.enabled)).toBe(false);
    await server.state({ status: "paused", paused: true });
    await expect(panel.getByRole("button", { name: "재개" })).toBeVisible();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await page.evaluate(() => document.exitPictureInPicture());
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await server.state({ status: "live", paused: false, muted: false });
    await expect.poll(() => page.evaluate(() => window.callTrack.enabled)).toBe(true);
    const tracks = () => page.evaluate(() => window.pictures.map(p => p.stream.getVideoTracks()[0].readyState));
    expect(await tracks()).toEqual(["ended"]);
    await expect.poll(color).not.toEqual(idle);

    await button.click();
    await expect.poll(tracks).toEqual(["ended", "live"]);
    await page.evaluate(() => window.pictures[1].show());
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await button.click();
    await expect.poll(tracks).toEqual(["ended", "ended"]);
    expect(await page.evaluate(() => window.callTrack.readyState)).toBe("live");
    await button.click();
    await expect.poll(tracks).toEqual(["ended", "ended", "live"]);
    await page.evaluate(() => window.pictures[2].show());
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await panel.getByRole("button", { name: "통화 종료" }).click();
    await expect.poll(tracks).toEqual(["ended", "ended", "ended"]);
    expect(await page.evaluate(() => document.pictureInPictureElement)).toBeNull();
    expect(peer.connections).toBe(1);
    await page.evaluate(() => window.micSource.context.close());
  },
);

test(
  "Voice Chat releases denied and late Picture-in-Picture requests without redialing",
  { tag: "@server-changes" },
  async ({ page }) => {
    const server = await setup(page, { history: false });
    const peer = await silentCall(page);
    await controlPictures(page);
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    const panel = page.locator("caffold-voice-chat caffold-content-dialog");
    const button = panel.getByRole("button", { name: /PiP/ });
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.connect();
    await button.click();
    await expect.poll(() => page.evaluate(() => window.pictures.length)).toBe(1);
    await page.evaluate(() => window.pictures[0].deny());
    await expect(page.getByText("작은 창을 열지 못했습니다.")).toBeVisible();
    expect(await page.evaluate(() => window.pictures[0].stream.getVideoTracks()[0].readyState)).toBe("ended");
    await page.keyboard.press("Escape");
    await button.click();
    await expect.poll(() => page.evaluate(() => window.pictures.length)).toBe(2);
    // A resolved request without a system window must release the video too.
    await page.evaluate(() => window.pictures[1].skip());
    await expect(page.getByText("작은 창을 열지 못했습니다.")).toBeVisible();
    expect(await page.evaluate(() => window.pictures[1].stream.getVideoTracks()[0].readyState)).toBe("ended");
    await page.keyboard.press("Escape");
    await button.click();
    await expect.poll(() => page.evaluate(() => window.pictures.length)).toBe(3);
    await page.evaluate(() => window.pictures[2].show());
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await page.evaluate(() => window.pictures[2].video.dispatchEvent(new Event("error")));
    await expect(button).toHaveAttribute("aria-pressed", "false");
    expect(await page.evaluate(() => window.pictures[2].stream.getVideoTracks()[0].readyState)).toBe("ended");

    await button.click();
    await expect.poll(() => page.evaluate(() => window.pictures.length)).toBe(4);
    await server.fail();
    await expect.poll(() => page.evaluate(() => window.callTrack.readyState)).toBe("ended");
    await page.evaluate(() => window.pictures[3].show());
    await expect.poll(() => page.evaluate(() => document.pictureInPictureElement === null)).toBe(true);
    expect(await page.evaluate(() => window.pictures[3].stream.getVideoTracks()[0].readyState)).toBe("ended");
    expect(peer.connections).toBe(1);
    await page.evaluate(() => window.micSource.context.close());
  },
);

for (const supported of [false, true]) {
  test(
    `Voice Chat checks a playing inline video before offering WebKit PiP (supported: ${supported})`,
    { tag: ["@server-changes", "@webkit"] },
    async ({ page }) => {
      const server = await setup(page, { history: false });
      const peer = await silentCall(page);
      await controlPictures(page);
      await page.addInitScript((supported) => {
        window.checks = [];
        const play = HTMLVideoElement.prototype.play;
        HTMLVideoElement.prototype.play = function () {
          if (supported && !window.pendingVideo && this.srcObject?.getVideoTracks().length) {
            window.pendingVideo = this.srcObject.getVideoTracks()[0];
            return new Promise((resolve) => { window.finishPreparing = resolve; });
          }
          return play.call(this);
        };
        HTMLVideoElement.prototype.webkitSupportsPresentationMode = function (mode) {
          window.checks.push({
            mode,
            mounted: this.isConnected && this.clientWidth > 0 && this.clientHeight > 0,
            playing: !this.paused && this.readyState >= 2,
            track: this.srcObject.getVideoTracks()[0],
            video: this,
          });
          return supported;
        };
        const request = HTMLVideoElement.prototype.requestPictureInPicture;
        let click;
        document.addEventListener("click", (event) => { click = event; }, true);
        HTMLVideoElement.prototype.requestPictureInPicture = function () {
          window.immediate = click?.eventPhase > 0 && window.checks.at(-1).video === this;
          return request.call(this);
        };
      }, supported);
      await page.goto("/bots/voice-chat");
      await page.locator("caffold-call-list .contact").first().click();
      await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
      const panel = page.locator("caffold-voice-chat caffold-content-dialog");
      const button = panel.getByRole("button", { name: /PiP/ });
      await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
      await server.connect();
      if (supported) {
        await expect.poll(() => page.evaluate(() => window.pendingVideo?.readyState)).toBe("live");
        await expect(button).toHaveCount(0);
        await panel.getByRole("button", { name: "닫기" }).click();
        await expect.poll(() => page.evaluate(() => window.pendingVideo.readyState)).toBe("ended");
        await page.locator("caffold-voice-chat .bar .info").click();
        await expect(button).toBeEnabled();
        await page.evaluate(() => window.finishPreparing());
      }
      await expect.poll(() => page.evaluate(() => window.checks.length)).toBe(1);
      expect(await page.evaluate(() => {
        const { mode, mounted, playing } = window.checks[0];
        return { mode, mounted, playing };
      })).toEqual({ mode: "picture-in-picture", mounted: true, playing: true });
      const tracks = () => page.evaluate(() => window.checks.map(c => c.track.readyState));
      if (!supported) {
        await expect(button).toHaveCount(0);
        await expect(panel.locator("[title*='PiP']")).toHaveCount(0);
        await expect.poll(tracks).toEqual(["ended"]);
        expect(await page.evaluate(() => window.pictures.length)).toBe(0);
      } else {
        await panel.getByRole("button", { name: "닫기" }).click();
        await expect(panel.locator(".call-info .name")).toHaveText("");
        await expect.poll(tracks).toEqual(["ended"]);
        await page.locator("caffold-voice-chat .bar .info").click();
        await button.click();
        expect(await page.evaluate(() => window.immediate)).toBe(true);
        await page.evaluate(() => window.pictures[0].show());
        await expect(button).toHaveAttribute("aria-pressed", "true");
        await panel.getByRole("button", { name: "닫기" }).click();
        await expect(panel.locator(".call-info .name")).toHaveText("");
        await expect.poll(tracks).toEqual(["ended", "live"]);
        await page.evaluate(() => document.exitPictureInPicture());
        await expect.poll(tracks).toEqual(["ended", "ended"]);
        await page.locator("caffold-voice-chat .bar .info").click();
        await button.click();
        await panel.getByRole("button", { name: "닫기" }).click();
        await expect(panel.locator(".call-info .name")).toHaveText("");
        await expect.poll(tracks).toEqual(["ended", "ended", "ended"]);
        await page.evaluate(() => window.pictures[1].show());
        await expect.poll(() => page.evaluate(() => document.pictureInPictureElement === null)).toBe(true);
        await page.locator("caffold-voice-chat .bar .info").click();
        await expect(button).toBeEnabled();
      }
      expect(peer.connections).toBe(1);
      expect(await page.evaluate(() => window.callTrack.readyState)).toBe("live");
      await panel.getByRole("button", { name: "통화 종료" }).click();
      await expect.poll(() => page.evaluate(() => window.checks.every(c => c.track.readyState === "ended"))).toBe(true);
      await expect.poll(() => page.evaluate(() => window.callTrack.readyState)).toBe("ended");
      await page.evaluate(() => window.micSource.context.close());
    },
  );
}

test(
  "Voice Chat hides Picture-in-Picture when the browser disables it",
  { tag: "@server-changes" },
  async ({ page }) => {
    const server = await setup(page, { history: false });
    const peer = await silentCall(page);
    await page.addInitScript(() => {
      Object.defineProperty(document, "pictureInPictureEnabled", { value: false });
    });
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.connect();
    const panel = page.locator("caffold-voice-chat caffold-content-dialog");
    await expect(panel.getByRole("button", { name: "일시정지" })).toBeEnabled();
    await expect(panel.getByRole("button", { name: /PiP/ })).toHaveCount(0);
    await panel.getByRole("button", { name: "통화 종료" }).click();
    await expect.poll(() => page.evaluate(() => window.callTrack.readyState)).toBe("ended");
    expect(peer.connections).toBe(1);
    await page.evaluate(() => window.micSource.context.close());
  },
);

test(
  "Voice Chat keeps the screen awake only for the visible live caller",
  { tag: "@server-changes" },
  async ({ page }) => {
    const server = await setup(page, { history: false });
    await silentCall(page);
    await page.addInitScript(() => {
      window.locks = [];
      Object.defineProperty(navigator, "wakeLock", {
        value: {
          request(type) {
            return new Promise((resolve) => {
              const lock = {
                type,
                releases: 0,
                grant: () => resolve(lock),
                async release() { this.releases++; },
              };
              window.locks.push(lock);
            });
          },
        },
      });
    });
    const locks = () => page.evaluate(() => window.locks.map((lock) => [lock.type, lock.releases]));
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    expect(await locks()).toEqual([]);
    await server.connect();
    await server.state({ muted: true });
    await expect.poll(locks).toEqual([["screen", 0]]);
    await page.evaluate(() => window.locks[0].grant());
    await server.state({ status: "paused", paused: true });
    await expect.poll(locks).toEqual([["screen", 1]]);
    await server.state({ status: "live", paused: false });
    await expect.poll(locks).toEqual([["screen", 1], ["screen", 0]]);

    // The grant requested before hiding arrives after a fresh one on return.
    await page.evaluate(() => {
      window.foregroundSource = window.__voiceSource;
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(await locks()).toHaveLength(2);
    await page.evaluate(() => {
      delete document.visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => page.evaluate(() =>
      window.__voiceSource !== window.foregroundSource && window.__voiceSource?.context,
    )).toBe(current);
    await expect.poll(locks).toHaveLength(3);
    await page.evaluate(() => {
      window.locks[2].grant();
      window.locks[1].grant();
    });
    await expect.poll(locks).toEqual([["screen", 1], ["screen", 1], ["screen", 0]]);
    await server.state({ status: "reconnecting" });
    await expect.poll(locks).toEqual([["screen", 1], ["screen", 1], ["screen", 1]]);
    await server.state({ status: "live" });
    await expect.poll(locks).toHaveLength(4);
    await page.locator("caffold-content-dialog").getByRole("button", { name: "통화 종료" }).click();
    await expect.poll(() => page.evaluate(() => window.callTrack.readyState)).toBe("ended");
    await page.evaluate(() => window.locks[3].grant());
    await expect.poll(locks).toEqual(Array(4).fill(["screen", 1]));
    await page.evaluate(() => window.micSource.context.close());
  },
);

test(
  "Voice Chat keeps calling when the screen lock is denied or unavailable",
  { tag: "@server-changes" },
  async ({ page }) => {
    const server = await setup(page, { history: false });
    const peer = await silentCall(page);
    await page.addInitScript(() => {
      window.lockAttempts = 0;
      Object.defineProperty(navigator, "wakeLock", {
        configurable: true,
        value: {
          async request() {
            window.lockAttempts++;
            throw new DOMException("Power saver", "NotAllowedError");
          },
        },
      });
    });
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.connect();
    await server.state({ muted: true });
    await expect.poll(() => page.evaluate(() => window.callTrack.enabled)).toBe(false);
    expect(await page.evaluate(() => window.lockAttempts)).toBe(1);
    await server.state({ status: "paused", paused: true });
    await page.evaluate(() => {
      Object.defineProperty(navigator, "wakeLock", { value: undefined });
    });
    await server.state({ status: "live", paused: false, muted: false });
    await expect.poll(() => page.evaluate(() => window.callTrack.enabled)).toBe(true);
    await expect.poll(() => peer.connections).toBe(1);
    await server.fail();
    await expect.poll(() => page.evaluate(() => window.callTrack.readyState)).toBe("ended");
    await page.evaluate(() => window.micSource.context.close());
  },
);

test(
  "Voice Chat recovers both audio directions while the calling page stays hidden",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    const server = await setup(page, { history: false });
    const peer = await silentCall(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "audioSession", { value: { type: "auto" } });
      Object.defineProperty(navigator, "mediaSession", {
        value: { micChanges: 0, setMicrophoneActive() { this.micChanges++; } },
      });
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (this instanceof HTMLAudioElement && this.srcObject instanceof MediaStream) {
          this.muted = true;
          window.speaker = this;
          window.outputTrack = this.srcObject.getAudioTracks()[0];
          window.speakerPlay = play.call(this);
          return window.speakerPlay;
        }
        return play.call(this);
      };
    });
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.connect();
    await expect.poll(() => page.evaluate(() => window.callTrack.enabled)).toBe(true);
    expect(await page.evaluate(() => navigator.audioSession.type)).toBe("play-and-record");
    const reported = () => page.evaluate(() => [
      navigator.mediaSession.playbackState, window.callTrack.enabled, navigator.mediaSession.micChanges,
    ]);
    expect(await reported()).toEqual(["playing", true, 0]);

    // A live call and an enabled microphone do not mean the player is ready.
    const expectPlayback = async () => {
      const start = await page.evaluate(() => window.speaker.currentTime);
      await expect.poll(() => page.evaluate(async (start) => {
        await window.speakerPlay;
        const { speaker } = window;
        return {
          context: window.rings[0].context.state,
          playing: speaker.srcObject?.active && !speaker.paused,
          advancing: speaker.currentTime > start,
        };
      }, start)).toEqual({ context: "running", playing: true, advancing: true });
    };
    await expectPlayback();

    // The browser can stop the media element without suspending Web Audio.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      window.speaker.pause();
    });
    await expectPlayback();

    // Interrupt the shared microphone and playback clock separately.
    await page.evaluate(async () => {
      const context = window.rings[0].context;
      const monitor = window.micSource.context;
      window.probe = monitor.createAnalyser();
      monitor.createMediaStreamSource(window.speaker.srcObject).connect(window.probe);
      window.foregroundSource = window.__voiceSource;
      await context.suspend();
    });
    await expectPlayback();
    expect(await page.evaluate(() => document.visibilityState)).toBe("hidden");

    // Send and receive separate signals after suspension. Nothing reaches a real device.
    expect(peer.receivedAudio).toBe(false);
    await page.evaluate(() => {
      const tone = window.micSource.context.createOscillator();
      tone.connect(window.micSource);
      tone.start();
    });
    await expect.poll(() => peer.receivedAudio).toBe(true);
    const signal = Int16Array.from({ length: 48000 }, (_, i) => Math.sin(i / 12) * 6000);
    await peer.play(Buffer.from(signal.buffer));
    await expect.poll(() => page.evaluate(() => {
      const samples = new Float32Array(window.probe.fftSize);
      window.probe.getFloatTimeDomainData(samples);
      return samples.some((value) => Math.abs(value) > 0.05);
    })).toBe(true);
    expect(peer.connections).toBe(1);
    await page.evaluate(() => {
      delete document.visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => page.evaluate(() =>
      window.__voiceSource !== window.foregroundSource && window.__voiceSource?.context,
    )).toBe(current);
    await server.state({ muted: true });
    await expect.poll(reported).toEqual(["playing", false, 0]);
    await server.state({ status: "paused", paused: true });
    await expect.poll(reported).toEqual(["paused", false, 0]);
    await page.evaluate(async () => {
      await window.rings[0].context.suspend();
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(await page.evaluate(() => window.rings[0].context.state)).toBe("suspended");
    await server.state({ status: "live", paused: false });
    await expect.poll(() => page.evaluate(() => window.rings[0].context.state)).toBe("running");
    expect(await page.evaluate(() => window.callTrack.enabled)).toBe(false);
    await page.locator("caffold-content-dialog").getByRole("button", { name: "통화 종료" }).click();
    await expect.poll(() => page.evaluate(() => [
      navigator.audioSession.type, window.tracks.length, window.callTrack.readyState,
      window.outputTrack.readyState, window.speaker.srcObject, window.rings[0].context.state,
    ])).toEqual(["auto", 1, "ended", "ended", null, "closed"]);
    expect(await reported()).toEqual(["none", false, 0]);
    await page.evaluate(() => window.micSource.context.close());
  },
);

test(
  "Voice Chat plays live Android media through an interruption and clears the old audio",
  { tag: "@server-changes" },
  async ({ page }) => {
    const server = await setup(page, { history: false });
    const peer = await silentCall(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "userAgent", { value: "Android" });
      window.players = [];
      window.revoked = [];
      const revoke = URL.revokeObjectURL;
      URL.revokeObjectURL = (url) => {
        window.revoked.push(url);
        revoke.call(URL, url);
      };
      // Analyse the decoded signal while keeping it off the real speaker.
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (this.src.startsWith("blob:") && !this.meter) {
          const ctx = window.micSource.context;
          const meter = this.meter = ctx.createAnalyser();
          const silent = ctx.createGain();
          silent.gain.value = 0;
          ctx.createMediaElementSource(this).connect(meter).connect(silent).connect(ctx.destination);
          this.initialURL = this.src;
          window.players.push(this);
        }
        return play.call(this);
      };
    });
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.connect();
    await expect.poll(() => page.evaluate(() => window.players[0]?.currentTime)).toBeGreaterThan(0);
    await page.evaluate(() => {
      window.foregroundSource = window.__voiceSource;
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const level = () => page.evaluate(() => {
      const meter = window.players.at(-1).meter;
      const samples = new Float32Array(meter.fftSize);
      meter.getFloatTimeDomainData(samples);
      return Math.max(...samples);
    });
    const signal = Buffer.from(Int16Array.from({ length: 96000 }, (_, i) => Math.sin(i / 12) * 6000).buffer);
    await peer.play(signal);
    await expect.poll(level).toBeGreaterThan(0.04);
    await expect.poll(() => page.evaluate(() => window.players[0].buffered.start(0))).toBeGreaterThan(0);
    expect(peer.receivedAudio).toBe(false);
    const before = await page.evaluate(() => {
      const p = window.players[0];
      const start = p.buffered.start(0);
      const end = p.buffered.end(0);
      p.currentTime = 0;
      return [p.duration === Infinity, start, end];
    });
    expect(before[0]).toBe(true);
    expect(before[2] - before[1]).toBeLessThan(2.1);
    await expect.poll(() => page.evaluate(() => window.players[0].currentTime)).toBeGreaterThan(before[2] - 0.3);

    // The wire's empty PCM frame cuts off already queued speech too.
    await peer.play(Buffer.alloc(0));
    const released = (index) => page.evaluate((i) => {
      const p = window.players[i];
      return p.paused && !p.hasAttribute("src") && window.revoked.includes(p.initialURL);
    }, index);
    await expect.poll(() => released(0)).toBe(true);
    await expect.poll(() => page.evaluate(() => window.players[1]?.currentTime)).toBeGreaterThan(0);
    expect(await level()).toBeLessThan(0.01);
    await peer.play(signal);
    await expect.poll(() => page.evaluate(() => window.players.length)).toBe(2);
    await expect.poll(level).toBeGreaterThan(0.04);
    // Pause is a foreground control. Wait for its state subscription to reopen.
    await page.evaluate(() => {
      delete document.visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => page.evaluate(() =>
      window.__voiceSource !== window.foregroundSource && window.__voiceSource?.context,
    )).toBe(current);
    await server.state({ status: "paused", paused: true });
    await expect.poll(() => released(1)).toBe(true);
    await server.state({ status: "live", paused: false });
    await expect.poll(() => page.evaluate(() => window.players[2]?.currentTime)).toBeGreaterThan(0);
    await page.evaluate(() => {
      const ctx = window.micSource.context;
      const tone = ctx.createOscillator();
      tone.connect(window.micSource);
      tone.start();
    });
    await expect.poll(() => peer.receivedAudio).toBe(true);
    const start = await page.evaluate(() => window.players[2].currentTime);
    await expect.poll(() => page.evaluate(() => window.players[2].currentTime)).toBeGreaterThan(start + 0.5);
    expect(await level()).toBeLessThan(0.01);
    expect(peer.connections).toBe(1);
    await page.locator("caffold-content-dialog").getByRole("button", { name: "통화 종료" }).click();
    await expect.poll(() => released(2)).toBe(true);
    expect(await page.evaluate(() => [
      window.players.length, window.tracks.length, window.callTrack.readyState,
    ])).toEqual([3, 1, "ended"]);
    await page.evaluate(() => window.micSource.context.close());
  },
);

test(
  "Voice Chat falls back on Android when the live media buffer fails",
  { tag: "@server-changes" },
  async ({ page }) => {
    const server = await setup(page, { history: false });
    const peer = await silentCall(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "userAgent", { value: "Android" });
      window.attempts = 0;
      MediaSource.prototype.addSourceBuffer = () => {
        window.attempts++;
        throw new DOMException("No Opus", "NotSupportedError");
      };
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        this.muted = true;
        if (this.srcObject) window.fallback = this;
        else window.failedPlayer = this;
        return play.call(this);
      };
    });
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.connect();
    await expect.poll(() => page.evaluate(() => window.fallback?.paused)).toBe(false);
    await page.evaluate(() => {
      const ctx = window.micSource.context;
      window.probe = ctx.createAnalyser();
      ctx.createMediaStreamSource(window.fallback.srcObject).connect(window.probe);
    });
    await peer.play(Buffer.from(Int16Array.from({ length: 48000 }, (_, i) => Math.sin(i / 12) * 6000).buffer));
    await expect.poll(() => page.evaluate(() => {
      const samples = new Float32Array(window.probe.fftSize);
      window.probe.getFloatTimeDomainData(samples);
      return Math.max(...samples);
    })).toBeGreaterThan(0.04);
    expect(await page.evaluate(() => [
      window.attempts, window.tracks.length, window.failedPlayer.hasAttribute("src"),
    ])).toEqual([1, 1, false]);
    expect(peer.connections).toBe(1);
    await page.locator("caffold-content-dialog").getByRole("button", { name: "통화 종료" }).click();
    await expect.poll(() => page.evaluate(() => window.fallback.srcObject)).toBe(null);
    await page.evaluate(() => window.micSource.context.close());
  },
);

test(
  "Voice Chat switches devices on one call and releases pending input on hangup",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const server = await setup(page, { history: false });
    const peer = await silentCall(page, ["수화기", "스피커폰"]);
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    const host = page.locator("caffold-voice-chat");
    const panel = host.locator("caffold-content-dialog");
    const select = panel.getByRole("combobox", { name: "통화 장치" });
    await expect(panel.locator(".waiting")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await expect(select).toHaveCount(0);
    await server.connect();
    await expect(select).toHaveValue("0");
    expect(peer.receivedAudio).toBe(false);
    await expect(select.locator("option")).toHaveCount(2);
    await select.selectOption("1");
    await expect(select).toHaveValue("1");
    const tracks = () => page.evaluate(() => window.tracks.map((track) =>
      track.readyState === "ended" ? "ended" : track.enabled ? "on" : "off",
    ));
    await expect.poll(tracks).toEqual(["ended", "on"]);
    await expect.poll(() => peer.receivedAudio).toBe(true);
    await waitForDialogMotion(panel.locator("dialog").first());
    await shot(page, info, "devices");
    await panel.getByRole("button", { name: "닫기" }).click();
    await host.locator(".bar .info").click();
    await expect(select).toHaveValue("1");

    await server.state({ muted: true });
    await expect.poll(tracks).toEqual(["ended", "off"]);
    await select.selectOption("0");
    await expect.poll(tracks).toEqual(["ended", "ended", "off"]);
    await server.state({ status: "paused", paused: true, muted: false });
    await page.evaluate(() => {
      const devices = navigator.mediaDevices;
      const enumerate = devices.enumerateDevices;
      const older = enumerate();
      devices.enumerateDevices = () => new Promise((resolve) => {
        window.releaseList = () => resolve(older);
      });
      devices.dispatchEvent(new Event("devicechange"));
      devices.enumerateDevices = enumerate;
      window.inputs.push("Bluetooth Headset ".repeat(5));
      devices.dispatchEvent(new Event("devicechange"));
    });
    await expect(select.locator("option")).toHaveCount(3);
    await page.evaluate(() => window.releaseList());
    await expect(select.locator("option")).toHaveCount(3);
    await select.selectOption("2");
    await expect.poll(tracks).toEqual(["ended", "ended", "ended", "off"]);
    await expect(select).toHaveValue("2");
    const row = panel.locator(".call-info");
    expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(select).toHaveAttribute("title", /Bluetooth Headset/);
    const pip = row.getByRole("button", { name: /PiP/ });
    if (await pip.count()) {
      await expect(pip).toHaveText("작은 창");
      const device = await select.boundingBox();
      expect(device.x + device.width).toBeLessThanOrEqual((await pip.boundingBox()).x);
    }
    await server.state({ status: "reconnecting" });
    await expect(select).toBeDisabled();
    await server.state({ status: "live", paused: false });
    await expect.poll(tracks).toEqual(["ended", "ended", "ended", "on"]);
    await page.evaluate(() => { window.failSwitch = true; });
    await select.selectOption("1");
    await expect(host.getByText("통화 장치를 변경하지 못했습니다.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(select).toHaveValue("2");
    expect(await tracks()).toEqual(["ended", "ended", "ended", "on"]);
    await page.evaluate(() => { window.failSwitch = false; window.waitForSwitch = true; });
    await select.selectOption("0");
    await expect(select).toBeDisabled();
    await panel.getByRole("button", { name: "통화 종료" }).click();
    await expect(host.locator(".bar")).toHaveCount(0);
    await page.evaluate(() => window.finishSwitch());
    await expect.poll(tracks).toEqual(Array(5).fill("ended"));
    expect(peer.connections).toBe(1);
    await expect(select).toHaveCount(0);
  },
);

test(
  "Voice Chat keeps the call device selected across language changes and opens it by keyboard",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    const server = await setup(page, { history: false });
    await silentCall(page, ["수화기", "스피커폰"]);
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    const panel = page.locator("caffold-voice-chat caffold-content-dialog");
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.connect();
    const select = panel.getByRole("combobox");
    await expect(select).toHaveAccessibleName("통화 장치");
    await setPageDisplayLocale(page, "ar");
    await expect(select).toHaveAccessibleName("جهاز المكالمة");
    await expect(select).toHaveAttribute("title", "수화기");
    await setPageDisplayLocale(page, "en");
    await expect(select).toHaveAccessibleName("Call device");
    await expect(select).toHaveValue("0");
    await waitForDialogMotion(panel.locator("dialog").first());
    await panel.locator("footer button").first().focus();
    await page.keyboard.press("f");
    const hint = actionHintDialog(page).getByRole("button", { name: / — Call device$/ });
    await expect(hint).toBeVisible();
    const key = await hint.getAttribute("data-action-hint-code");
    await page.keyboard.type(key.toLowerCase());
    await expect(select).toBeFocused();
  },
);

test(
  "Voice Chat holds the meter and controls in place across call states",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const server = await setup(page, { history: false });
    const { play } = await silentCall(page);
    // The real audio graph receives synthetic samples. Silence only the
    // destination after the analyser, including in a headed browser.
    await page.addInitScript(() => {
      const connect = AnalyserNode.prototype.connect;
      AnalyserNode.prototype.connect = function (destination) {
        const gain = this.context.createGain();
        gain.gain.value = 0;
        gain.connect(destination);
        return connect.call(this, gain);
      };
    });
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    const host = page.locator("caffold-voice-chat");
    const panel = host.locator("caffold-content-dialog");
    await expect(panel.locator(".waiting")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.connect();
    await expect(panel.locator(".lines p")).toHaveCount(5);
    await panel.getByRole("button", { name: "닫기" }).click();
    await expect(panel.locator("dialog").first()).toBeHidden();
    const bar = host.locator(".bar");
    const meter = bar.locator("caffold-voice-level-meter");
    const segments = meter.locator(".task-voice-level-segment");
    await expect(segments).toHaveCount(8);
    const positions = () => bar.locator("caffold-voice-level-meter, .controls button").evaluateAll(
      (nodes) => nodes.map((node) => [node.offsetLeft, node.offsetWidth, node.offsetTop]),
    );
    const initial = await positions();
    expect(initial).toHaveLength(4);
    const phone = info.project.name === "phone";
    if (phone) {
      const name = await bar.locator(".name").boundingBox();
      const status = await bar.locator(".status").boundingBox();
      expect(status.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
      for (const [, width] of initial.slice(1)) expect(width).toBeGreaterThanOrEqual(40);
    }

    const tone = new Int16Array(24000 * 4);
    for (let i = 0; i < tone.length; i++) {
      const amplitude = 0.12 + 0.11 * Math.sin(i / 1300);
      tone[i] = Math.sin(i / 16) * 32767 * amplitude;
    }
    await play(Buffer.from(tone.buffer));
    const moving = () => segments.evaluateAll((bars) =>
      bars.filter((el) => Number(el.style.opacity) > 0.25).length,
    );
    await expect.poll(moving).toBe(8);
    await shot(page, info, "bar");
    await server.state({ status: "paused", paused: true });
    await expect(bar.locator(".label :visible")).toHaveText("일시정지");
    await expect.poll(moving).toBe(0);
    expect(await positions()).toEqual(initial);
    await shot(page, info, "bar-paused");
    await server.state({ status: "reconnecting" });
    await expect(bar.locator(".label :visible")).toHaveText("재연결 중");
    await expect(bar.locator(".controls button:disabled")).toHaveCount(2);
    expect(await positions()).toEqual(initial);
    await shot(page, info, "bar-reconnecting");
    await server.state({ status: "live", paused: false, connectedAt: Date.now() - 3661000 });
    await expect(bar.locator(".elapsed")).toContainText("01:01:");
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await shot(page, info, "bar-dark");
    if (phone) {
      await page.setViewportSize({ width: 320, height: 640 });
      await expect(meter).toBeHidden();
      await expect(bar.locator(".controls button:enabled")).toHaveCount(3);
      expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      await shot(page, info, "bar-narrow");
    }
    await bar.getByRole("button", { name: "통화 종료" }).click();
    await expect(bar).toHaveCount(0);
  },
);

test(
  "Voice Chat fits localized labels and actions on a narrow phone",
  { tag: "@phone" },
  async ({ page }, info) => {
    const server = await setup(page, { history: false, title: "긴 봇 이름 ".repeat(12) });
    await silentCall(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/bots/voice-chat");
    const list = page.locator("caffold-call-list");
    await list.locator(".contact").first().click();
    const dial = page.locator("caffold-call-dial");
    const name = dial.locator('[slot="description"]');
    await expect(name).toBeVisible();
    expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await dial.getByRole("button", { name: "통화 시작" }).click();
    const host = page.locator("caffold-voice-chat");
    const dialog = host.locator("caffold-content-dialog");
    await expect(dialog.locator(".waiting")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.connect();
    await expect(dialog.locator(".lines p")).toHaveCount(5);
    await waitForDialogMotion(dialog.locator("dialog").first());
    const content = dialog.locator(".viewer, .call-info, .scroll, footer, footer button");
    const overflow = () => content.evaluateAll((nodes) =>
      Math.max(...nodes.map((node) => {
        const { left, right } = node.getBoundingClientRect();
        return Math.max(-left, right - window.innerWidth, node.scrollWidth - node.clientWidth);
      })),
    );
    expect(await overflow()).toBeLessThanOrEqual(1);
    await shot(page, info, "live-narrow");
    await page.evaluate(() => document.documentElement.style.setProperty("--interface-scale", "1.25"));
    for (const locale of ["ko", "de", "fr", "ru", "ar"]) {
      await setPageDisplayLocale(page, locale);
      await server.state({ status: "reconnecting", paused: true, muted: true });
      await expect(dialog.locator("footer button:disabled")).toHaveCount(2);
      expect(await overflow(), locale).toBeLessThanOrEqual(1);
      for (const area of [list.locator("header"), host.locator(".bar")]) {
        expect(await area.evaluate((node) => node.scrollWidth - node.clientWidth), locale).toBeLessThanOrEqual(1);
      }
      const controls = dialog.locator("footer button");
      const geometry = () => controls.evaluateAll((buttons) =>
        buttons.map((button) => [button.offsetLeft, button.offsetWidth, button.offsetHeight]),
      );
      const before = await geometry();
      expect(before).toHaveLength(3);
      await server.state({ status: "live", paused: false, muted: false });
      await expect(dialog.locator("footer button:enabled")).toHaveCount(3);
      expect(await geometry(), locale).toEqual(before);
    }
  },
);

test(
  "Voice Chat still opens past calls without a key",
  { tag: "@server-steady" },
  async ({ page }) => {
    await setup(page, { key: false });
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .record").first().click();
    const panel = page.locator("caffold-voice-chat caffold-content-dialog");
    await expect(panel.locator(".lines p")).toHaveCount(5);
    await panel.getByRole("button", { name: "닫기" }).click();
    await page.locator("caffold-call-list article .tool").first().click();
    await expect(page.locator("caffold-settings-voice-chat-page")).toBeVisible();
  },
);

test(
  "Voice Chat rows show returned focus as their background, without a ring",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }) => {
    await setup(page);
    await page.goto("/bots/voice-chat");
    const list = page.locator("caffold-call-list");
    const clear = "rgba(0, 0, 0, 0)";

    const call = list.locator("article").first();
    const record = call.locator(".record");
    await expect(call).toHaveCSS("background-color", clear);
    await record.press("Enter");
    const detail = page.locator("caffold-voice-chat caffold-content-dialog dialog").first();
    await expect(detail).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(detail).toBeHidden();
    await expect(record).toBeFocused();
    await expect(record).toHaveCSS("outline-style", "none");
    await expect(call).not.toHaveCSS("background-color", clear);

    await list.getByRole("button", { name: "연락처" }).press("Enter");
    const contact = list.locator(".contact").first();
    await expect(contact).toHaveCSS("background-color", clear);
    await contact.press("Enter");
    const dial = page.locator("caffold-call-dial dialog").first();
    await expect(dial).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dial).toBeHidden();
    await expect(contact).toBeFocused();
    await expect(contact).toHaveCSS("outline-style", "none");
    await expect(contact).not.toHaveCSS("background-color", clear);
  },
);

test(
  "Another window reads, keeps its place and ends the original call without opening audio",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const server = await setup(page);
    let sockets = 0;
    await page.routeWebSocket("**/api/calls/*/socket", () => {
      sockets++;
    });
    await page.addInitScript(() => {
      window.lockAttempts = 0;
      Object.defineProperty(navigator, "wakeLock", {
        value: { request: async () => { window.lockAttempts++; } },
      });
    });
    await page.goto("/bots/voice-chat");
    const host = page.locator("caffold-voice-chat");
    const panel = host.locator("caffold-content-dialog");
    const list = page.locator("caffold-call-list");
    await expect(list.locator("article")).toHaveCount(4);
    await server.observe();
    await expect(host.locator(".bar")).toContainText("다른 창이나 기기에서 통화 중");
    await expect(list.locator("article")).toHaveCount(5);
    await list.locator("article .tool").first().click();
    const dial = page.locator("caffold-call-dial");
    const dialog = dial.getByRole("dialog", { name: "통화 걸기" });
    await expect(dialog).toBeFocused();
    await waitForDialogMotion(dialog);
    await expect(dial.locator(".choice")).toContainText("Sandeul");
    await expect(dial.getByRole("button", { name: "통화 시작" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await host.locator(".bar .info").click();
    await expect(host.locator(".bar caffold-voice-level-meter")).toHaveCount(0);
    await expect(panel.locator("footer button")).toHaveCount(1);
    await expect(panel.getByRole("button", { name: /PiP/ })).toHaveCount(0);
    await expect(panel.locator("select")).toHaveCount(0);
    await expect(panel.locator(".lines p")).toHaveCount(5);
    await waitForDialogMotion(panel.locator("dialog").first());
    const lines = Array.from({ length: 50 }, (_, i) => ({ ...text[i % 5], index: i }));
    await emit(page, {
      type: "snapshot",
      active: { callId: current, botId, status: "live", connectedAt: Date.now() - 312000 },
      callId: current,
      lines,
    });
    const scroll = panel.locator(".scroll");
    await expect(panel.locator(".lines p")).toHaveCount(50);
    const lastLineClear = () => scroll.evaluate((el) => {
      const last = el.querySelector(".lines p:last-child");
      return el.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom >=
        parseFloat(getComputedStyle(el).paddingBottom) - 1;
    });
    await expect.poll(lastLineClear).toBe(true);
    const edge = () => panel.locator(".viewer").evaluate((el) => {
      const style = getComputedStyle(el, "::after");
      return [style.backgroundImage.includes("linear-gradient"), style.pointerEvents, style.gridRowStart, style.zIndex];
    });
    const fade = await edge();
    expect(fade).toEqual([true, "none", "2", "1"]);
    const infoTop = (await panel.locator(".call-info").boundingBox()).y;
    await scroll.evaluate((el) => {
      el.scrollTop = 180;
    });
    expect((await panel.locator(".call-info").boundingBox()).y).toEqual(infoTop);
    await shot(page, info, "observer");
    await emit(page, {
      type: "line",
      callId: current,
      line: { ...lines[49], text: "끝 문장을 수정했습니다." },
    });
    await emit(page, { type: "line", callId: current, line: { ...lines[1], index: 50 } });
    await expect(panel.locator(".lines p")).toHaveCount(51);
    expect(await scroll.evaluate((el) => el.scrollTop)).toBe(180);
    server.save([...lines, { ...lines[1], index: 50 }]);
    const position = () =>
      panel
        .locator(".lines p")
        .nth(5)
        .evaluate((el) => el.getBoundingClientRect().top);
    const before = await position();
    await panel.getByRole("button", { name: "통화 종료" }).click();
    await expect(panel.locator(".meta")).toBeVisible();
    await expect(panel.locator("footer")).toHaveCount(0);
    expect(await edge()).toEqual(fade);
    const summary = "문서 검토 회신을 확인했습니다.\n모바일 검토는 다시 요청하지 않고 기다리기로 했습니다.";
    await server.summary(summary);
    await expect(panel.locator(".meta p")).toHaveText(summary);
    await expect.poll(async () => Math.abs((await position()) - before)).toBeLessThan(2);
    expect(sockets).toBe(0);
    expect(await page.evaluate(() => window.lockAttempts)).toBe(0);
    await page.keyboard.press("Escape");
    // The close event clears the previous summary after the leaving motion.
    await expect(panel.locator(".meta")).toHaveCount(0);
    await list.locator(".record").first().click();
    await expect(panel.locator(".meta p")).toBeVisible();
    await expect(panel.locator(".meta p")).toHaveText(summary);
    await waitForDialogMotion(panel.locator("dialog").first());
    expect(await scroll.evaluate((el) => el.scrollTop)).toBe(0);
    await scroll.evaluate((el) => {
      const first = el.querySelector(".meta p").getBoundingClientRect();
      el.scrollTop = first.top - el.getBoundingClientRect().top + 10;
    });
    expect(await edge()).toEqual(fade);
    await shot(page, info, "history-scroll");
    await scroll.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    expect(await lastLineClear()).toBe(true);
    await page.keyboard.press("Escape");
    await list.locator("article .tool").first().click();
    await expect(dial.getByRole("button", { name: "통화 시작" })).toBeEnabled();
  },
);

test(
  "Voice Chat cancels before connection and opens a disconnection from the bar",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const server = await setup(page, { history: false });
    await silentCall(page);
    await page.goto("/bots/voice-chat");
    const list = page.locator("caffold-call-list");
    const host = page.locator("caffold-voice-chat");
    const dial = page.locator("caffold-call-dial");
    const panel = host.locator("caffold-content-dialog");
    const start = async () => {
      await list.locator(".contact").first().click();
      await dial.getByRole("button", { name: "통화 시작" }).click();
      await expect(panel.locator(".waiting")).toBeVisible();
    };
    await start();
    await panel.getByRole("button", { name: "발신 취소" }).click();
    await expect(panel.locator("dialog").first()).toBeHidden();
    await expect(host.locator(".bar")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.callTrack.readyState)).toBe("ended");
    expect(await page.evaluate(() => window.rings[0].stopped)).toBe(true);
    await start();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe(current);
    await server.connect();
    await expect(panel.locator(".lines p")).toHaveCount(5);
    await page.keyboard.press("Escape");
    await expect(panel.locator("dialog").first()).toBeHidden();
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe("");
    await server.fail();
    const status = host.locator(".bar .status");
    await expect(status).toHaveText("연결 끊김");
    if (info.project.name === "phone") {
      const name = await host.locator(".bar .name").boundingBox();
      expect((await status.boundingBox()).y).toBeGreaterThanOrEqual(name.y + name.height - 1);
    }
    await shot(page, info, "disconnected");
    await host.locator(".bar .info").click();
    await expect(panel.locator(".lines p")).toHaveCount(5);
    await expect(host.locator(".bar")).toHaveCount(0);
    await expect(panel.locator("footer")).toHaveCount(0);
    await expect(panel.getByRole("alert")).toHaveText("음성 서비스와 연결이 끊겼습니다.");
  },
);

test(
  "Voice Chat stops ringing on a setup failure with the details closed",
  { tag: "@server-changes" },
  async ({ page }) => {
    const server = await setup(page, { history: false });
    await silentCall(page);
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    await page.locator("caffold-call-dial").getByRole("button", { name: "통화 시작" }).click();
    const host = page.locator("caffold-voice-chat");
    await expect(host.locator(".waiting")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect.poll(() => page.evaluate(() => window.__voiceSource?.context)).toBe("");
    expect(await page.evaluate(() => window.rings.map((s) => !!s.stopped))).toEqual([false]);
    await server.fail();
    await expect(host.locator(".bar")).toHaveAttribute("data-state", "failed");
    expect(await page.evaluate(() => window.rings[0].stopped)).toBe(true);
    expect(await page.evaluate(() => window.callTrack.readyState)).toBe("ended");
  },
);

test(
  "Voice Chat shows why a session was rejected beside the call on a narrow phone",
  { tag: "@phone" },
  async ({ page }) => {
    await setup(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/bots/voice-chat");
    const list = page.locator("caffold-call-list");
    await list.locator(".record").last().click();
    const panel = page.locator("caffold-voice-chat caffold-content-dialog");
    await expect(panel.getByRole("alert")).toHaveText("음성 서비스에서 접근을 거부했습니다. (HTTP 403)");
    await waitForDialogMotion(panel.locator("dialog").first());
    await setPageDisplayLocale(page, "fr");
    await expect(panel.getByRole("alert")).toHaveText("Accès au service vocal refusé. (HTTP 403)");
    const remove = panel.getByRole("button", { name: "Supprimer" });
    await expect(remove).toHaveText("Supprimer");
    for (const el of [remove, panel.locator(".call-info"), panel.locator(".scroll"), list.locator(".description")]) {
      expect(await el.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    }
  },
);

test(
  "Voice Chat distinguishes a rejected preview from missing audio and allows a retry",
  { tag: "@server-changes" },
  async ({ page }) => {
    await setup(page, { history: false });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "audioSession", { value: { type: "auto" } });
    });
    const errors = [
      { code: "voice_connection_failed", message: "OpenAI requires Responses write access. (api.responses.write)" },
      { code: "voice_preview_empty", message: "No preview audio received." },
    ];
    await page.route("**/api/voice-chat/preview", (route) =>
      route.fulfill({ status: 503, json: { error: errors.shift() } }),
    );
    await page.goto("/bots/voice-chat");
    // The dial lists the voices of the language the page had when it opened.
    await expect(page.locator("html")).toHaveAttribute("lang", "ko");
    await page.locator("caffold-call-list .contact").first().click();
    const dial = page.locator("caffold-call-dial");
    await expect(dial.locator(".pick").first()).toBeVisible();
    const play = dial.locator(".play").first();
    await play.click();
    await expect(dial.getByRole("alert")).toHaveText("OpenAI 키에 Responses 쓰기 권한이 필요합니다. (api.responses.write)");
    expect(await page.evaluate(() => navigator.audioSession.type)).toBe("auto");
    await page.evaluate(() => { navigator.audioSession.type = "play-and-record"; });
    await setPageDisplayLocale(page, "en");
    await expect(dial.getByRole("alert")).toHaveText("OpenAI requires Responses write access. (api.responses.write)");
    await expect(dial.locator("header h2")).toHaveText("Call");
    await expect(play).toHaveAccessibleName("Play sample Noeul");
    await play.click();
    await expect(dial.getByRole("alert")).toHaveText("No preview audio received.");
    expect(await page.evaluate(() => navigator.audioSession.type)).toBe("play-and-record");
    await expect(dial.locator(".choice")).toContainText("Sandeul");
  },
);

test(
  "Voice Chat plays incoming samples immediately and stops from the same button",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    await setup(page, { history: false });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "audioSession", { value: { type: "ambient" } });
      const fetch = window.fetch;
      window.fetch = (url, init) => {
        if (url !== "/api/voice-chat/preview") return fetch(url, init);
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) { window.preview = controller; },
        })));
      };
      window.sources = [];
      AudioBufferSourceNode.prototype.start = function () {
        window.sources.push(this);
      };
      AudioBufferSourceNode.prototype.stop = function () { this.stopped = true; };
    });
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    const dial = page.locator("caffold-call-dial");
    await expect(dial.locator(".pick").first()).toBeVisible();
    const play = dial.locator(".play").first();
    await waitForDialogMotion(dial.locator("dialog").first());
    const box = await play.boundingBox();
    await play.click();
    await expect(play.locator(".spinner")).toHaveCount(1);
    const session = () => page.evaluate(() => navigator.audioSession.type);
    expect(await session()).toBe("playback");
    await expect(dial.locator(".pick").first().locator(".info")).toHaveText("한국어 · 여성형");
    expect(await play.boundingBox()).toEqual(box);

    // End a network chunk halfway through a PCM16 sample. Keep the body
    // open until after the user has stopped the first audible chunk.
    await page.evaluate(() => window.preview.enqueue(new Uint8Array([0, 32, 0])));
    await expect(play).toHaveAccessibleName("미리 듣기 정지 Noeul");
    expect(await page.evaluate(() => window.sources[0].buffer.getChannelData(0)[0])).toBe(0.25);
    expect(await play.boundingBox()).toEqual(box);
    await shot(page, info, "voices");
    await play.focus();
    await page.keyboard.press("Enter");
    await expect(play).toHaveAccessibleName("미리 듣기 Noeul");
    await expect(play).toBeFocused();
    expect(await page.evaluate(() => window.sources[0].stopped)).toBe(true);
    expect(await session()).toBe("ambient");

    await page.evaluate(() => {
      window.preview.enqueue(new Uint8Array([64]));
      window.preview.close();
    });
    await play.click();
    await expect.poll(() => page.evaluate(() => window.sources.length)).toBe(3);
    expect(await page.evaluate(() => window.sources[2].buffer.getChannelData(0)[0])).toBe(0.5);
    await page.evaluate(() => {
      window.sources[0].onended();
      window.sources[1].onended();
    });
    await expect(play).toHaveAccessibleName("미리 듣기 정지 Noeul");
    expect(await session()).toBe("playback");
    await page.evaluate(() => window.sources[2].onended());
    expect(await session()).toBe("ambient");
    await expect(play).toHaveAccessibleName("미리 듣기 Noeul");
    await expect(dial.locator(".choice")).toContainText("Sandeul");
  },
);

test(
  "Voice Chat uses only the latest preview and reuses earlier samples without changing the voice",
  { tag: "@server-changes" },
  async ({ page }) => {
    await setup(page, { history: false });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "audioSession", { value: { type: "ambient" } });
      window.samples = [];
      AudioBufferSourceNode.prototype.start = function () {
        window.samples.push(this.buffer.length);
      };
      AudioBufferSourceNode.prototype.stop = function () {};
    });
    const waiting = [];
    await page.route("**/api/voice-chat/preview", (route) => {
      waiting.push(route);
    });
    await page.goto("/bots/voice-chat");
    await page.locator("caffold-call-list .contact").first().click();
    const dial = page.locator("caffold-call-dial");
    await expect(dial.locator(".pick").first()).toBeVisible();
    const play = dial.locator(".play");
    await play.first().click();
    await play.nth(1).click();
    await expect.poll(() => waiting.length).toBe(2);
    const sample = (index, n) => waiting[index].fulfill({ body: Buffer.alloc(n * 2) });
    const played = () => page.evaluate(() => window.samples);
    await sample(1, 30);
    await expect.poll(played).toEqual([30]);
    await sample(0, 15);
    await play.first().click();
    await expect.poll(played).toEqual([30, 15]);
    await play.nth(2).click();
    await expect.poll(() => waiting.length).toBe(3);
    await dial.locator(".language select").selectOption("en");
    expect(await page.evaluate(() => navigator.audioSession.type)).toBe("ambient");
    await sample(2, 60);
    await expect(dial.locator(".choice")).toContainText("Sandeul");
    await play.first().click();
    await expect.poll(() => waiting.length).toBe(4);
    await dial.locator(".language select").selectOption("ko");
    expect(await page.evaluate(() => navigator.audioSession.type)).toBe("ambient");
    await sample(3, 90);
    await dial.locator(".language select").selectOption("en");
    await expect(dial.locator(".pick").first()).toContainText("Pearl");
    expect(await played()).toEqual([30, 15]);
    await play.first().click();
    await expect.poll(played).toEqual([30, 15, 90]);
    expect(waiting).toHaveLength(4);
    await dial.locator(".selectors label:first-child select").selectOption("gemini-live-1");
    await expect(dial.locator(".choice")).toContainText("Noeul");
  },
);

test(
  "Voice Chat invalidates only the changed preview language on reopening the dialer",
  { tag: "@server-changes" },
  async ({ page }) => {
    const server = await setup(page, { history: false });
    const requests = [];
    await page.route("**/api/voice-chat/preview", (route) => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ body: Buffer.alloc(24000) });
    });
    await page.addInitScript(() => {
      window.samples = 0;
      AudioBufferSourceNode.prototype.start = function () { window.samples++; };
      AudioBufferSourceNode.prototype.stop = function () {};
    });
    await page.goto("/bots/voice-chat");
    const contact = page.locator("caffold-call-list .contact").first();
    const dial = page.locator("caffold-call-dial");
    for (const round of [1, 2, 3]) {
      if (round === 3) server.previewHashes.ko = "ko2";
      await contact.click();
      await expect(dial.locator(".pick").first()).toBeVisible();
      await dial.locator(".play").first().click();
      await expect.poll(() => page.evaluate(() => window.samples)).toBe(round * 2 - 1);
      await dial.locator(".language select").selectOption("en");
      await dial.locator(".play").first().click();
      await expect.poll(() => page.evaluate(() => window.samples)).toBe(round * 2);
      await page.keyboard.press("Escape");
      await expect(dial.locator("dialog").first()).not.toBeVisible();
    }
    expect(requests.map(({ language }) => language)).toEqual(["ko", "en", "ko"]);
    expect(requests[0]).toEqual({
      language: "ko", choice: { provider: "openai", model: models[0][1], voice: "noeul" },
    });
    expect(requests[2]).toEqual(requests[0]);
  },
);

test(
  "Voice Chat opens setup with neither a key nor history",
  { tag: "@server-changes" },
  async ({ page }) => {
    await setup(page, { history: false, key: false });
    await page.goto("/bots/voice-chat");
    const settings = page.locator("caffold-settings-voice-chat-page");
    await expect(settings).toBeVisible();
    await expect(providerStatus(settings, "openai")).toHaveText("키 없음");
    await expect(settings.getByRole("switch")).toBeChecked();
    await settings.getByRole("switch").uncheck();
    await expect(settings.getByRole("switch")).not.toBeChecked();
    await expect(settings.getByRole("switch")).toBeEnabled();
    await page.goto("/bots");
    await expect(page.locator("caffold-bot-navigator")).toContainText("나침반");
    await expect(
      page.locator("caffold-bot-navigator").getByRole("button", { name: "음성 대화" }),
    ).toHaveCount(0);
  },
);

test(
  "Voice Chat settings add, replace, and remove a provider's key in its dialogs",
  { tag: "@server-steady" },
  async ({ page }) => {
    await setup(page, { history: false, key: false });
    await page.goto("/settings/voice-chat");
    const settings = page.locator("caffold-settings-voice-chat-page");
    await settings.getByRole("button", { name: "OpenAI: 키 등록" }).click();
    const dialog = formDialog(page, { name: "OpenAI API 키" });
    await expect(dialog).toContainText("Live와 Responses 쓰기 접근이 필요합니다.");
    await dialog.getByLabel("API 키", { exact: true }).fill("sk-e2e-secret");
    await dialog.getByRole("button", { name: "저장" }).click();
    await expect(dialog).toBeHidden();
    await expect(providerStatus(settings, "openai")).toHaveText("키 저장됨");
    await expect(providerStatus(settings, "google")).toHaveText("키 없음");

    const manage = settings.getByRole("button", { name: "OpenAI: 키 관리" });
    await expect(manage).toBeFocused();
    await manage.click();
    await settings.getByRole("button", { name: "키 교체" }).click();
    const replacement = dialog.getByLabel("새 API 키", { exact: true });
    await expect(replacement).toHaveValue("");
    await replacement.fill("sk-e2e-other-secret");
    await dialog.getByRole("button", { name: "교체" }).click();
    await expect(dialog).toBeHidden();
    await expect(manage).toBeFocused();

    await manage.click();
    await settings.getByRole("button", { name: "키 제거" }).click();
    const confirm = formDialog(page, { name: "OpenAI API 키를 제거할까요?" });
    await expect(confirm).toContainText("다시 쓰려면 새 키를 등록해야 합니다.");
    await confirm.getByRole("button", { name: "제거" }).click();
    await expect(confirm).toBeHidden();
    await expect(providerStatus(settings, "openai")).toHaveText("키 없음");
  },
);

test(
  "Voice Chat settings keep a refused key in its dialog with the reason",
  { tag: "@server-steady" },
  async ({ page }) => {
    await setup(page, { history: false, key: false });
    await page.route("**/api/voice-chat/settings", (route) =>
      route.request().method() === "PUT"
        ? route.fulfill({
            status: 400,
            json: { error: { code: "invalid_key", message: "The API key is not valid." } },
          })
        : route.fallback(),
    );
    await page.goto("/settings/voice-chat");
    const settings = page.locator("caffold-settings-voice-chat-page");
    await settings.getByRole("button", { name: "OpenAI: 키 등록" }).click();
    const dialog = formDialog(page, { name: "OpenAI API 키" });
    const key = dialog.getByLabel("API 키", { exact: true });
    await key.fill("sk-e2e-secret");
    await dialog.getByRole("button", { name: "저장" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("The API key is not valid.");
    await expect(key).toHaveValue("sk-e2e-secret");
    await expect(settings.getByText("음성 대화를 불러오지 못했습니다.")).toHaveCount(0);
  },
);

test(
  "leaving Voice Chat settings closes the key dialog with what was typed in it",
  { tag: "@server-steady" },
  async ({ page }) => {
    await setup(page, { history: false, key: false });
    await page.goto("/settings/name-and-icon");
    const navigator = page.locator("caffold-settings-navigator");
    await navigator.getByRole("button", { name: "음성 대화" }).click();
    const settings = page.locator("caffold-settings-voice-chat-page");
    const add = settings.getByRole("button", { name: "OpenAI: 키 등록" });
    await add.click();
    const dialog = formDialog(page, { name: "OpenAI API 키" });
    const key = dialog.getByLabel("API 키", { exact: true });
    await key.fill("sk-e2e-secret");

    await page.goBack();
    await expect(settings).toBeHidden();
    await expect(dialog).toBeHidden();

    await page.goForward();
    await add.click();
    await expect(key).toHaveValue("");
    await dialog.getByRole("button", { name: "취소" }).click();
    await expect(add).toBeFocused();
  },
);

test(
  "Voice Chat respects larger conversation type and long Bot names after switching to RTL",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const title = "🧭 " + "متابعة الطلبات والموافقات للمشاريع ".repeat(4);
    const server = await setup(page, { title });
    await page.goto("/bots/voice-chat");
    const list = page.locator("caffold-call-list");
    await expect(list.locator("article")).toHaveCount(4);
    await setPageDisplayLocale(page, "ar");
    await page.evaluate(() =>
      document.documentElement.style.setProperty("--conversation-font-size", "22px"),
    );
    await server.observe();
    const host = page.locator("caffold-voice-chat");
    const bar = host.locator(".bar");
    await expect(bar).toContainText(title.trim());
    await expect(bar.getByRole("button", { name: "إنهاء المكالمة" })).toBeVisible();
    for (const row of [bar, list.locator("article").first()]) {
      expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    await bar.locator(".info").click();
    const panel = host.locator("caffold-content-dialog");
    await expect(panel.locator(".lines p").first()).toHaveCSS("font-size", "22px");
    await expect(panel.locator("footer button")).toHaveCount(1);
    await waitForDialogMotion(panel.locator("dialog").first());
    const bounds = await panel.locator(".viewer").boundingBox();
    for (const child of [".call-info", ".scroll", "footer", "footer button"]) {
      const box = await panel.locator(child).boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(bounds.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
    }
    await shot(page, info, "rtl");
    await page.keyboard.press("Escape");
    await expect(panel.locator("dialog").first()).toBeHidden();
    await expect(bar.locator(".info")).toBeFocused();
    await setPageDisplayLocale(page, "ko");
    await expect(bar).toContainText("다른 창");
  },
);

for (const [locale, length, title] of [
  ["ar", "short", "☕ 일상 대화"],
  ["ar", "long", "☕ 일상 대화와 주말 계획 ".repeat(8)],
  ["en", "short", "☕ محادثة يومية"],
  ["en", "long", "☕ محادثة يومية وخطط نهاية الأسبوع ".repeat(8)],
]) {
  test(
    `Voice Chat starts a ${length} Bot name in the other direction where the ${locale} interface starts`,
    { tag: ["@desktop", "@phone"] },
    async ({ page }) => {
      const server = await setup(page, { history: false, title });
      await page.goto("/bots/voice-chat");
      await setPageDisplayLocale(page, locale);
      const contact = page.locator("caffold-call-list .contact bdi").first();
      const placements = { contact: await contact.evaluate(namePlacement) };

      await server.observe();
      const host = page.locator("caffold-voice-chat");
      placements.bar = await host.locator(".bar .name").evaluate(namePlacement);

      await host.locator(".bar .info").click();
      const detail = host.locator(".call-info .name");
      await expect(detail).toHaveText(title);
      await waitForDialogMotion(host.locator("caffold-content-dialog dialog").first());
      placements.detail = await detail.evaluate(namePlacement);

      const expected = {
        direction: locale === "ar" ? "ltr" : "rtl",
        offset: 0,
        clipped: length === "long",
        beginsInView: true,
      };
      expect(placements).toEqual({ contact: expected, bar: expected, detail: expected });
    },
  );
}

// How far the visible part of a name sits from the edge where the interface
// starts its line, and whether the name's first character is in view.
function namePlacement(name) {
  const text = document.createTreeWalker(name, NodeFilter.SHOW_TEXT).nextNode();
  const range = document.createRange();
  range.selectNodeContents(name);
  const drawn = range.getBoundingClientRect();
  range.setStart(text, 0);
  range.setEnd(text, 1);
  const first = range.getBoundingClientRect();

  const box = name.getBoundingClientRect();
  const line = name.parentElement.getBoundingClientRect();
  const inset = parseFloat(getComputedStyle(name.parentElement).paddingInlineStart);
  const offset = document.documentElement.dir === "rtl"
    ? line.right - inset - Math.min(drawn.right, box.right)
    : Math.max(drawn.left, box.left) - line.left - inset;

  return {
    direction: getComputedStyle(name).direction,
    // Rounding can give -0, which toEqual tells apart from 0.
    offset: Math.round(offset) + 0,
    clipped: name.scrollWidth > name.clientWidth,
    beginsInView: first.left >= box.left - 0.5 && first.right <= box.right + 0.5,
  };
}

test(
  "Voice Chat offers contacts and settings in Action Hints",
  { tag: "@server-steady" },
  async ({ page }) => {
    await setup(page, { history: false });
    await page.goto("/bots/voice-chat");
    const list = page.locator("caffold-call-list");
    await expect(list.locator(".contact")).toHaveCount(6);
    const hints = await enterActionHints(page);
    await expect(hints.getByRole("button", { name: / — 통화 걸기 🧭 나침반$/ })).toBeVisible();
    await expect(hints.getByRole("button", { name: / — 설정$/ }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(hints).toBeHidden();
  },
);

test(
  "Voice Chat opens the existing Bot composer for an empty address book",
  { tag: "@server-steady" },
  async ({ page }) => {
    await setup(page, { history: false });
    await page.route("**/api/workspaces", (route) => route.fulfill({ json: [] }));
    await page.goto("/bots/voice-chat");
    const list = page.locator("caffold-call-list");
    await expect(list).toContainText("아직 봇이 없습니다");
    await list.getByRole("button", { name: "새 봇 만들기" }).click();
    await expect(page).toHaveURL("/bots/new");
    await expect(page.locator("caffold-bot-new")).toBeVisible();
  },
);

test(
  "Voice Chat leaves Recent open after deleting its final entry with no key",
  { tag: "@server-changes" },
  async ({ page }) => {
    await setup(page, { history: "single", key: false });
    await page.goto("/bots/voice-chat");
    const list = page.locator("caffold-call-list");
    await list.locator(".record").click();
    const viewer = page.locator("caffold-voice-chat caffold-content-dialog");
    await viewer.getByRole("button", { name: "삭제" }).click();
    await page
      .locator("caffold-voice-chat caffold-form-dialog[danger]")
      .getByRole("button", { name: "삭제" })
      .click();
    await expect(viewer.locator("dialog").first()).toBeHidden();
    await expect(list.getByRole("button", { name: "최근 통화" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(list).toContainText("통화 기록이 없습니다");
    await expect(page).toHaveURL("/bots/voice-chat");
  },
);
