import { expect, test } from "@playwright/test";
import sharp from "sharp";
import {
  actionHintDialog,
  activateActionHint,
  activateActionHintIntoPopover,
  enterActionHints,
  popoverActionHintDialog,
} from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { waitForDialogMotion } from "./support/dialog-frame.js";
import { pinnedBand } from "./support/pinned-band.js";
import {
  activeListTask,
  emitTaskDetailBootstrap,
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  installEventSourceMock,
  mockAgentModels,
} from "./support/task-fixtures.js";
import { setPageDisplayLocale } from "./support/display-locale.js";

const botId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d91";
const taskId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d93";
const workspaceId = "board-space";
const url = `/workspaces/${workspaceId}/board`;
const task = {
  botId,
  taskId,
  ...canonicalTaskState("idle"),
  title: "Caffold PM",
  cwd: "data/workspaces/private",
  cwdPath: "data/workspaces/private",
  relativeCwd: "",
  worktree: null,
  createdMs: Date.now(),
  updatedMs: Date.now(),
  unseen: false,
};
const detail = {
  taskId,
  syncState: "ready",
  revision: 1,
  eventRevision: 1,
  task,
  events: [],
  eventsPage: { nextCursor: null },
  pendingApprovals: [],
  eventsRange: { from: null, to: null },
  historyLoading: false,
};

const colors = [
  "blue",
  "green",
  "purple",
  "amber",
  "teal",
  "sky",
  "gray",
  "slate",
  "brown",
  "red",
  "coral",
  "orange",
  "yellow",
  "lime",
  "cyan",
  "indigo",
  "violet",
  "magenta",
  "pink",
  "rose",
];
const names = [
  "기획",
  "진행 중",
  "콘텐츠",
  "검토 중",
  "배포",
  "프론트엔드",
  "다국어",
  "기반 작업",
  "문서",
  "긴급",
  "사용자 확인 필요",
  "시나리오",
  "구현 완료",
  "번역 완료",
  "영상 승인",
  "원고 확정",
  "편집 완료",
  "시안 확정",
  "릴리스 전에 반드시 확인할 항목",
  "회고",
];
const labels = colors.map((color, position) => ({
  labelId: String(position),
  sectionId: null,
  position,
  color,
  name: names[position],
}));

const titles = [
  "보드 데모 시나리오",
  "제품 소개 영상 제작",
  "영상 최종 검수",
  "웹사이트 개편 기획",
  "새 홈페이지 구현",
  "배포 전 통합 검수",
  "한국어 원고 확정",
  "12개 언어 번역",
  "프로덕션 배포",
];
const taskNames = [
  "영상 구성안 작성",
  "보드 데모 장면 구성",
  "자막과 전환 확인",
  "개편 범위와 목표 정리",
  "메인 화면과 섹션 구성",
  "모바일·데스크톱 확인",
  "소개 문구 다듬기",
  "언어별 소개 문구 검토",
  "배포 워크플로 확인",
];
const issues = titles.map((title, i) => ({
  issueId: `i${i}`,
  title,
  column: (i % 3) - 1,
  row: Math.floor(i / 3) - 1,
  labelIds: [[0], [2], [2, 3], [0, 1], [1, 5], [3], [2], [6], [4]][i].map(String),
  taskId: `worker${i}`,
  botId: null,
  boxId: null,
  closedAt: null,
  path: `${url}?issue=i${i}`,
}));
const edges = [
  [3, 0],
  [0, 1],
  [1, 2],
  [2, 5],
  [3, 4],
  [4, 5],
  [3, 6],
  [6, 7],
  [7, 5],
  [5, 8],
].map(([a, b]) => ({
  sourceNodeId: `i${a}`,
  targetNodeId: `i${b}`,
}));
const tasks = issues.map((issue, i) => ({
  ...activeListTask({
    ...task,
    ...canonicalTaskState(i === 4 ? "active" : "idle"),
    taskId: issue.taskId,
    title: taskNames[i],
  }),
  archived: i === 0,
  unseen: i === 6,
  recovery: false,
}));
const graph = { workspaceId, issues, labels, labelSections: [], lists: [], boxes: [], edges, tasks };

const lead = { ...activeListTask(task), botId, workspaceId };
const reviewer = {
  ...lead,
  ...canonicalTaskState("active"),
  botId: "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d95",
  taskId: "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d97",
  title: "출시 검수",
};

const schedule = {
  botId,
  botName: task.title,
  scheduleId: "daily",
  issueId: "i8",
  name: "배포 후 상태 확인",
  startLocal: "2026-12-16T09:00",
  timeZone: "Asia/Seoul",
  nextRunAt: "2026-12-16T00:00:00Z",
  recurrence: { frequency: "daily", interval: 1, times: ["09:00"] },
};

const closed = Array.from({ length: 23 }, (_, n) => ({
  issueId: `past${n}`,
  title:
    ["홈페이지 개편 범위 합의", "기존 문서와 링크 점검", "브랜드 색상 대비 확인", "배포 환경 조사"][
      n
    ] ?? `이전 이슈 ${n}`,
  labels: [labels[n % 6]],
  boxId: null,
  closedAt: new Date(Date.now() - (n + 1) * 3600000).toISOString(),
}));

async function visit(page, board = graph, query = "", blockLibrary = false) {
  await installBrowserDefaults(page);
  await installEventSourceMock(page, { registryKey: "__boardSources", autoOpen: true });
  await mockAgentModels(page);
  await page.route("**/api/server/settings", (r) =>
    r.fulfill({ json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ko" } }),
  );
  await page.route(/\/api\/tasks(?:\?|$)/, (r) => r.fulfill({ json: activeTaskProjection([]) }));
  await page.route(`**/api/tasks/${taskId}*`, (r) => r.fulfill({ json: detail }));
  await page.route(/\/api\/workspaces(?:\?|$)/, (r) =>
    r.fulfill({
      json: [{
        workspaceId,
        name: "Office",
        bots: [lead],
      }],
    }),
  );
  await page.route("**/api/workspaces/*/closed-issues*", (r) => {
    const older = new URL(r.request().url()).searchParams.get("cursor");
    return r.fulfill({
      json: {
        issues: older ? closed.slice(20) : closed.slice(0, 20),
        nextCursor: older ? null : "older",
      },
    });
  });

  await page.route("**/api/bots/*/schedules/daily", (r) =>
    r.fulfill({
      json: {
        ...schedule,
        active: true,
        prompt: "배포 후 **상태** 확인",
        previousScheduleId: "prior",
        nextScheduleId: null,
      },
    }),
  );

  await page.route("**/api/bots/*/schedules/prior", (r) =>
    r.fulfill({
      json: {
        ...schedule,
        scheduleId: "prior",
        active: false,
        nextRunAt: null,
        prompt: "이전 배포 요건",
        previousScheduleId: null,
        nextScheduleId: "daily",
      },
    }),
  );

  await page.route("**/api/workspaces/*/issues/*", (r) => {
    if (r.request().method() === "DELETE") return r.fulfill({ json: null });
    const id = new URL(r.request().url()).pathname.split("/").at(-1);
    const issue = [...issues, ...closed].find((c) => c.issueId === id);
    if (!issue) return r.fulfill({ status: 404, json: { error: { code: "issue_not_found" } } });
    return r.fulfill({
      json: {
        ...graph,
        issues: [
          {
            labelIds: ["0"],
            ...issue,
            description:
              "**홈페이지와 영상**, 언어별 결과를 함께 확인한다.\n\n- 폰에서 소개 영상을 확인한다.\n- 각 언어의 문서 링크를 확인한다.",
          },
        ],
        neighbors: issues.filter((i) => i.issueId !== id),
      },
    });
  });
  if (blockLibrary) await page.route("**/@msagl/core@*/dist.min.js", (r) => r.abort());

  await page.goto(url + "?bot=" + botId + (query ? "&" + query.slice(1) : ""));
  await page.waitForFunction(
    () =>
      window.__botBoardSource?.readyState === 1 && window.__botScheduleListSource?.readyState === 1,
  );
  await page.evaluate(
    (data) => window.__botScheduleListSource.emit("workspace-schedule-list-snapshot", data),
    { workspaceId, schedules: [schedule] },
  );
  if (board) await publish(page, board);
  return page.locator("caffold-bot-board");
}

async function publish(page, board) {
  await page.evaluate((data) => window.__botBoardSource.emit("workspace-board-snapshot", data), board);
}

async function publishBots(page, bots) {
  await page.waitForFunction(() => window.__botListSource?.readyState === 1);
  await page.evaluate(
    (rows) => window.__botListSource.emit("bot-list-snapshot", rows),
    [{ workspaceId, name: "Office", bots }],
  );
}

function assign(board, changes) {
  return { ...board, issues: board.issues.map((issue) => ({ ...issue, ...changes[issue.issueId] })) };
}

async function answerAssigned(page, board) {
  await page.route("**/api/workspaces/*/issues/*", (r) => {
    const id = new URL(r.request().url()).pathname.split("/").at(-1);
    return r.fulfill({
      json: {
        ...board,
        issues: [{ ...board.issues.find((issue) => issue.issueId === id), description: "" }],
        neighbors: board.issues.filter((issue) => issue.issueId !== id),
      },
    });
  });
}

// Whether a name too long for its box is cut at its end, so its first letter
// stays in view at whichever side its own direction starts.
function truncatedAtEnd(name) {
  const text = document.createTreeWalker(name, NodeFilter.SHOW_TEXT).nextNode();
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, 1);
  const letter = range.getBoundingClientRect();
  const clip = name.getBoundingClientRect();
  return (
    name.scrollWidth > name.clientWidth &&
    letter.left >= clip.left - 0.5 &&
    letter.right <= clip.right + 0.5
  );
}

test(
  "the board follows the bot and navigates related issues and schedules in one dialog",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const board = await visit(page);

    const requests = [];
    const opening = Promise.withResolvers();
    await page.route("**/api/bots/*/schedules/*", async (route) => {
      requests.push(route.request().url().split("/").at(-1));
      if (requests.length === 1) {
        await opening.promise;
        return route.fulfill({ status: 500, json: { error: { message: "failed" } } });
      }
      return route.fallback();
    });

    const surface = board.locator("caffold-issue-graph");
    const tools = board.locator("caffold-board-tools");
    await expect(surface.locator(".card")).toHaveCount(9);
    await expect(surface.locator(".wire")).toHaveCount(10);
    await expect(surface.locator(".card").first()).toBeVisible();
    await expect(board.getByText("열린 이슈 9개")).toBeVisible();

    const header = page.locator("caffold-bot-header");
    const columns = async (locator) =>
      locator.evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return Math.round(r.x + r.width / 2);
        }),
      );
    const expected = [];
    for (const name of ["자동화", "구독한 작업", "봇 정보"]) {
      expected.push(...(await columns(header.getByRole("button", { name, exact: true }))));
    }
    expect(await columns(tools.locator("button.tool[popovertarget]"))).toEqual(expected);
    await expect(tools.locator("button.tool[aria-pressed=true] + .count")).toBeVisible();
    await expect(tools.getByRole("button", { name: "미니맵" })).not.toHaveAttribute("popovertarget");
    await expect(board.locator("caffold-board-minimap .box")).toHaveCount(9);
    await captureReviewScreenshot(page, info, "board");

    await tools.locator('[popovertarget="zoom"]').click();
    const zoom = tools.locator("#zoom");
    await expect(zoom.locator(".percent")).toHaveValue("100%");
    await captureReviewScreenshot(page, info, "zoom");
    const fit = zoom.getByRole("button", { name: "전체 맞춤" });
    await fit.click();
    await expect(fit).toHaveAttribute("aria-pressed", "true");
    await captureReviewScreenshot(page, info, "zoom-fit");
    await page.keyboard.press("Escape");
    await expect(zoom).toBeHidden();
    await captureReviewScreenshot(page, info, "fit");

    const card = surface.locator('[data-issue="i5"]');
    await card.click();
    const dialog = board.locator("caffold-content-dialog .body");
    await expect(board.getByRole("dialog")).toHaveCount(1);
    await expect(dialog.getByText("홈페이지와 영상", { exact: true })).toBeVisible();
    await expect(dialog.getByText(names[18], { exact: true })).toHaveCount(0);
    await captureReviewScreenshot(page, info, "issue");
    await dialog.getByRole("button", { name: /프로덕션 배포/ }).click();
    await expect(dialog.getByRole("button", { name: /배포 후 상태 확인/ })).toBeVisible();
    expect(requests).toEqual([]);

    await dialog.getByRole("button", { name: /배포 후 상태 확인/ }).click();
    await expect(dialog.locator(".spinner")).toBeVisible();

    opening.resolve();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /배포 후 상태 확인/ })).toBeVisible();

    await dialog.getByRole("button", { name: "다시 시도" }).press("Enter");
    await expect(dialog.locator("caffold-copy-value")).toBeVisible();
    await expect(dialog).toBeFocused();
    await expect(dialog.locator("strong")).toHaveText("상태");
    await expect(dialog.locator("dt").first()).toHaveText("담당 봇");
    await expect(dialog.locator("dd").first()).toHaveText(task.title);
    await expect(dialog.locator("dt").nth(1)).toHaveText("상태");
    await captureReviewScreenshot(page, info, "schedule");

    await dialog.getByRole("button", { name: "이전 버전" }).click();
    await expect(dialog).toContainText("이전 배포 요건");
    await expect(dialog).toContainText("교체됨");
    await expect(board.getByRole("dialog")).toHaveCount(1);

    await dialog.getByRole("button", { name: "다음 버전" }).click();
    await expect(dialog).toContainText("활성");
    expect(requests).toEqual(["daily", "daily", "prior", "daily"]);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(card).toBeFocused();

    await tools.locator('[popovertarget="closed"]').click();
    await expect(tools.locator(".closed")).toHaveCount(20);
    await captureReviewScreenshot(page, info, "closed");
    await tools.locator(".closed").last().scrollIntoViewIfNeeded();
    await expect(tools.locator(".closed")).toHaveCount(23);
    await tools.locator(".closed").last().click();
    const remove = dialog.getByRole("button", { name: "영구 삭제" });
    await expect(remove).toBeVisible();
    await captureReviewScreenshot(page, info, "closed-detail");

    await remove.click();
    await expect(board.getByRole("dialog", { name: "이 이슈를 영구 삭제할까요?" })).toBeFocused();
    await captureReviewScreenshot(page, info, "delete");
    await page.keyboard.press("Escape");
    await expect(board.getByRole("button", { name: "취소" })).toBeHidden();
    await expect(remove).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await tools.locator('[popovertarget="layers"]').click();
    await expect(tools.locator(".badge")).toHaveCount(20);
    await captureReviewScreenshot(page, info, "labels");
    await page.keyboard.press("Escape");
    await page.locator("html").evaluate((el) => (el.dataset.theme = "dark"));
    await captureReviewScreenshot(page, info, "dark");
    await tools.locator('[popovertarget="layers"]').click();
    await expect(tools.locator(".badge")).toHaveCount(20);
    await captureReviewScreenshot(page, info, "labels-dark");
  },
);

test(
  "a deep link moves once, and a position swap keeps focus and the same card",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const board = await visit(page, graph, "?issue=i5");
    const card = board.locator('[data-issue="i5"]');
    await expect(card).toBeVisible();
    const center = () =>
      card.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const v = el.closest(".viewport").getBoundingClientRect();
        return Math.round(r.x + r.width / 2 - v.x - v.width / 2);
      });
    await expect.poll(center).toBeLessThan(2);
    expect(await center()).toBeGreaterThan(-2);

    await card.focus();
    const initial = await card.elementHandle();
    await publish(page, {
      ...graph,
      issues: issues.map((i) =>
        i.issueId === "i5" ? { ...i, column: 0 } : i.issueId === "i4" ? { ...i, column: 1 } : i,
      ),
    });
    await expect.poll(center).toBeCloseTo(-248, 0);
    await expect(card).toBeFocused();
    expect(await initial.evaluate((e) => e.isConnected)).toBe(true);
    await publish(page, graph);
    await expect.poll(center).toBeGreaterThan(-2);

    await card.click();
    await board.getByRole("button", { name: "보드에서 찾기" }).click();
    await expect(board.getByRole("dialog")).toBeHidden();
    await expect.poll(center).toBeLessThan(2);
    await captureReviewScreenshot(page, info, "linked");
  },
);

test("an empty board suggests a prompt only when opened with a bot", {
  tag: "@server-steady"
}, async ({ page }) => {
  const board = await visit(page, {
    ...graph,
    issues: [],
    edges: [],
    tasks: [],
  });
  const guidance = board.locator(".empty p");
  const botGuidance = [
    "봇이 진행할 일과 그 관계를 정리해 보여줍니다.",
    "“지금까지 우리가 논의한 내용을 보드에 정리해 줘”라고 말해 보세요.",
  ];
  await expect(guidance).toHaveText(botGuidance);

  await page.locator("caffold-app-shell").evaluate((shell, workspaceId) => {
    shell.navigateToRoute({ kind: "bots", workspaceId, board: true });
  }, workspaceId);
  await expect(page).toHaveURL(url);
  await expect(board.getByText("열린 이슈가 없습니다.")).toBeVisible();
  await expect(guidance).toHaveText([
    "이 워크스페이스의 봇들이 함께 사용하는 보드입니다.",
  ]);

  await page.goBack();
  await expect(page).toHaveURL(url + "?bot=" + botId);
  await expect(guidance).toHaveText(botGuidance);
});

test(
  "empty and disconnected boards work without the routing library",
  { tag: "@all-viewports" },
  async ({ page }, info) => {
    const requests = [];
    page.on("request", (r) => {
      if (r.url().includes("@msagl/core")) requests.push(r.url());
    });
    const board = await visit(page, {
      workspaceId, labelSections: [], lists: [], boxes: [], issues: [], edges: [], tasks: [], labels: [],
    });
    await expect(board.getByText("열린 이슈가 없습니다.")).toBeVisible();
    await expect(board.getByRole("button", { name: "미니맵" })).toBeDisabled();
    await expect(board.locator("caffold-board-minimap")).toHaveCount(0);
    await captureReviewScreenshot(page, info, "empty");

    await publish(page, {
      ...graph,
      issues: [
        {
          ...issues[8],
          taskId: null,
          title: "아주 긴 제목과 라벨을 여러 줄로 읽을 수 있는 일정 전용 카드입니다",
          labelIds: labels.map((l) => l.labelId),
          row: 0,
          column: 0,
        },
      ],
      edges: [],
    });
    await expect(board.locator(".card")).toBeVisible();
    await expect(board.locator(".card .badge")).toHaveCount(20);
    await expect(board.locator("caffold-board-minimap .pill")).toHaveCount(20);
    await expect(board.locator(".link")).toHaveCount(1);
    await captureReviewScreenshot(page, info, "long");
    expect(requests).toEqual([]);

    for (const locale of [
      "en",
      "ko",
      "es",
      "ja",
      "zh-Hans",
      "zh-Hant",
      "pt",
      "fr",
      "de",
      "it",
      "ru",
      "ar",
    ]) {
      await setPageDisplayLocale(page, locale);
      await expect(board.locator(".tool svg")).toHaveCount(4);
      const toggle = board.locator(".tool[aria-pressed]");
      const label = await toggle.getAttribute("aria-label");
      expect(label).toBeTruthy();
      await expect(toggle).toHaveAttribute("title", label);
    }
    await captureReviewScreenshot(page, info, "rtl");
  },
);

test(
  "the dot grid stays anchored to the origin across unequal dot offsets at fractional zoom",
  { tag: "@server-steady" },
  async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    const board = await visit(page, { ...graph, issues: issues.slice(3, 6), edges: [] });
    const cards = board.locator(".card");
    await expect(cards).toHaveCount(3);
    await expect(board.locator(".sheet[data-ready]")).toBeVisible();

    // Sample the unobstructed grid two steps above each card, then halfway to the next dot.
    const checkColumns = async (step) => {
      const image = await page.screenshot({ scale: "css", animations: "disabled" });
      const { data, info } = await sharp(image).greyscale().raw().toBuffer({ resolveWithObject: true });
      const pixel = (x, y) => data[Math.floor(y) * info.width + Math.floor(x)];
      const origin = await cards.nth(1).boundingBox();
      for (const card of await cards.all()) {
        const { x, y, width } = await card.boundingBox();
        const row = y - 2 * step;
        for (const side of [x, x + width]) {
          const edge = origin.x + Math.round((side - origin.x) / step) * step;
          const dot = pixel(edge, row);
          expect(pixel(edge + step / 2, row) - dot).toBeGreaterThan(8);
          expect(pixel(edge, row + step / 2) - dot).toBeGreaterThan(8);
        }
      }
    };

    await checkColumns(16);
    await board.locator('[popovertarget="zoom"]').click();
    const field = board.locator("#zoom .percent");
    await field.fill("67");
    await field.press("Enter");
    await page.keyboard.press("Escape");
    await expect(field).toBeHidden();
    await board.locator(".viewport").evaluate((el) => new Promise((resolve) => {
      el.addEventListener("scroll", () => resolve(), { once: true });
      el.scrollBy({ left: 37, top: -26, behavior: "instant" });
    }));
    await checkColumns(16 * 0.67);
  },
);

test(
  "zoom presets follow the visible center and scale through scrolling, resizing and a new layout",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const wide = { ...graph, issues: [issues[4], { ...issues[5], column: 5 }], edges: [] };
    const board = await visit(page, wide);
    const viewport = board.locator(".viewport");
    const open = board.locator('[popovertarget="zoom"]');
    await expect(board.locator(".card").first()).toBeVisible();
    await open.click();
    const panel = board.locator("#zoom");
    const origin = panel.getByRole("button", { name: "원점 복귀" });
    const fit = panel.getByRole("button", { name: "전체 맞춤" });
    const selected = panel.getByRole("button", { pressed: true });
    await expect(origin).toHaveAttribute("aria-pressed", "true");
    await expect(panel.getByRole("slider")).toHaveValue("500");

    const height = (locator) => locator.evaluate((el) => el.offsetHeight);
    expect(await height(panel.locator("caffold-segmented-control"))).toBe(
      await height(page.locator("caffold-bot-header caffold-segmented-control")),
    );
    expect(await height(panel.getByRole("button", { name: "축소", exact: true }))).toBe(await height(open));

    const x = await viewport.evaluate((el) => el.scrollLeft);
    await viewport.evaluate((el) => el.scrollBy(60, 0));
    await expect(selected).toHaveCount(0);
    await captureReviewScreenshot(page, info, "zoom-manual");
    await page.keyboard.press("Escape");
    await open.click();
    await expect(selected).toHaveCount(0);
    await viewport.evaluate((el, left) => el.scrollTo(left, el.scrollTop), x);
    await expect(origin).toHaveAttribute("aria-pressed", "true");

    await fit.click();
    await expect(fit).toHaveAttribute("aria-pressed", "true");
    const field = panel.locator(".percent");
    const previous = await field.inputValue();
    const size = page.viewportSize();
    await page.setViewportSize({ width: size.width - 30, height: size.height });
    await expect(selected).toHaveCount(0);
    await expect(field).toHaveValue(previous);

    await fit.click();
    await expect(fit).toHaveAttribute("aria-pressed", "true");
    const resized = await field.inputValue();
    await publish(page, { ...wide, issues: [issues[4]] });
    await expect(selected).toHaveCount(0);
    await origin.click();
    await expect(origin).toHaveAttribute("aria-pressed", "true");
    await expect(field).toHaveValue(resized);

    // With only the origin card, both targets coincide at 100%.
    await field.fill("100");
    await field.press("Enter");
    await expect(fit).toHaveAttribute("aria-pressed", "true");
    await expect(selected).toHaveCount(1);
    await panel.getByRole("button", { name: "확대", exact: true }).click();
    await expect(origin).toHaveAttribute("aria-pressed", "true");
  },
);

test(
  "a sub-percent fit shows the complete scale and steps up to the slider minimum",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page }) => {
    const wide = { ...graph, issues: [issues[4], { ...issues[5], column: 10000 }], edges: [] };
    const board = await visit(page, wide);
    await expect(board.locator(".card").first()).toBeVisible();
    await board.locator('[popovertarget="zoom"]').click();
    const field = board.locator(".percent");
    const normal = await field.evaluate((el) => el.clientWidth);
    await board.getByRole("button", { name: "전체 맞춤" }).click();
    await expect(field).toHaveValue(/^0\.0\d+%$/);
    const width = await field.evaluate((el) => [el.clientWidth, el.scrollWidth]);
    expect(width[0]).toBeGreaterThan(normal);
    expect(width[1] - width[0]).toBeLessThanOrEqual(2);
    await expect(board.getByRole("slider")).toHaveValue("0");
    await board.getByRole("button", { name: "확대", exact: true }).click();
    await expect(field).toHaveValue("10%");
    expect(await field.evaluate((el) => el.clientWidth)).toBe(normal);
  },
);

test("a touch pinch follows the moving midpoint without opening the card", {
  tag: ["@foldable", "@phone"]
}, async ({ page }, info) => {
  const board = await visit(page);
  const card = board.locator('[data-issue="i4"]');
  await expect(card).toBeVisible();
  const before = await card.boundingBox();
  const x = Math.round(before.x + 76);
  const y = Math.round(before.y + 40);
  const client = await page.context().newCDPSession(page);
  const touch = (type, touchPoints) => client.send("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [{ x: x - 30, y }, { x: x + 30, y }]);
  await touch("touchMove", [{ x: x - 40, y: y + 10 }, { x: x + 50, y: y + 10 }]);
  await expect.poll(async () => (await card.boundingBox()).width).toBeCloseTo(before.width * 1.5, 0);
  await touch("touchMove", [{ x: x - 50, y: y + 20 }, { x: x + 70, y: y + 20 }]);
  await touch("touchEnd", []);
  const after = await card.boundingBox();
  expect(after.width).toBeCloseTo(before.width * 2, 0);
  expect(Math.abs(after.x + (x - before.x) * 2 - (x + 10))).toBeLessThan(2);
  expect(Math.abs(after.y + (y - before.y) * 2 - (y + 20))).toBeLessThan(2);
  expect(await page.evaluate(() => visualViewport.scale)).toBe(1);
  await expect(board.getByRole("dialog")).toHaveCount(0);
  await captureReviewScreenshot(page, info, "pinch");

  await expect(board.locator(".viewport")).toHaveCSS("scrollbar-width", "none");
  await touch("touchStart", [{ x, y }]);
  await touch("touchMove", [{ x: x - 60, y }]);
  await touch("touchEnd", []);
  await expect.poll(async () => (await card.boundingBox()).x).toBeLessThan(after.x - 10);
  await client.detach();
});

test("a pinch needs two uninterrupted contacts inside the board canvas", {
  tag: "@foldable"
}, async ({ page }) => {
  const board = await visit(page);
  const card = board.locator('[data-issue="i4"]');
  await expect(board.locator("caffold-board-minimap .view")).toBeVisible();
  const before = await card.boundingBox();
  const touch = (type, targets) => card.evaluate((el, { type, targets }) => {
    const map = el.getRootNode().querySelector("caffold-board-minimap");
    const touches = targets.map((offset, identifier) => new Touch({
      identifier,
      target: offset === "map" ? map : el,
      clientX: offset === "map" ? 50 : el.getBoundingClientRect().x + offset,
      clientY: el.getBoundingClientRect().y + 20,
    }));
    return el.dispatchEvent(new TouchEvent(type, { touches, bubbles: true, cancelable: true }));
  }, { type, targets });
  expect(await touch("touchstart", ["map", 60])).toBe(true);
  await touch("touchmove", ["map", 100]);
  await touch("touchend", []);
  expect(await card.boundingBox()).toEqual(before);

  expect(await touch("touchstart", [40, 80])).toBe(false);
  await touch("touchstart", [40, 80, 120]);
  await touch("touchend", [40, 80]);
  await touch("touchmove", [20, 100]);
  await touch("touchend", []);
  expect(await card.boundingBox()).toEqual(before);
});

test("a cancelled pinch on a list row releases the next tap and ignores duplicate gestures", {
  tag: "@foldable"
}, async ({ page }) => {
  const board = await visit(page, listBoard, "?list=review");
  const row = board.locator(".list-frame .list-item-button").first();
  await expect(row).toBeEnabled();
  const before = await row.boundingBox();
  const x = Math.round(before.x + before.width / 2);
  const y = Math.round(before.y + before.height / 2);
  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", {
    type: "touchStart", touchPoints: [{ x: x - 30, y }, { x: x + 30, y }],
  });

  // A browser may also report the same touch pair as a gesture.
  await row.evaluate((el) => {
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "scale", { value: type === "gesturestart" ? 1 : 3 });
      el.dispatchEvent(event);
    }
  });
  expect((await row.boundingBox()).width).toBe(before.width);

  await client.send("Input.dispatchTouchEvent", {
    type: "touchMove", touchPoints: [{ x: x - 45, y }, { x: x + 45, y }],
  });
  await expect.poll(async () => (await row.boundingBox()).width).toBeCloseTo(before.width * 1.5, 0);
  await client.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  await client.detach();
  await expect(board.getByRole("dialog")).toHaveCount(0);

  await row.tap();
  await expect(board.locator(".body h3")).toHaveText(titles[0]);
});

test("a trackpad pinch zooms the board under the pointer and ordinary wheel still scrolls", {
  tag: "@desktop"
}, async ({ page }, info) => {
  const board = await visit(page);
  const card = board.locator('[data-issue="i4"]');
  const region = board.locator("caffold-board-minimap .view");
  await expect(region).toBeVisible();
  const mapWidth = (await region.boundingBox()).width;
  const before = await card.boundingBox();
  const x = Math.round(before.x + 36);
  const y = Math.round(before.y + 24);
  const client = await page.context().newCDPSession(page);
  await client.send("Input.synthesizePinchGesture", { x, y, scaleFactor: 2, gestureSourceType: "mouse" });
  await client.detach();
  await expect.poll(async () => (await card.boundingBox()).width).toBeCloseTo(before.width * 2, 0);
  const after = await card.boundingBox();
  expect(Math.abs(after.x + (x - before.x) * 2 - x)).toBeLessThan(2);
  expect(Math.abs(after.y + (y - before.y) * 2 - y)).toBeLessThan(2);
  expect(await page.evaluate(() => visualViewport.scale)).toBe(1);
  expect((await region.boundingBox()).width).toBeLessThan(mapWidth);
  await captureReviewScreenshot(page, info, "pinch");

  await expect(board.locator(".viewport")).toHaveCSS("scrollbar-width", "auto");
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, 60);
  await expect.poll(async () => (await card.boundingBox()).y).toBeLessThan(after.y - 10);
  await board.locator('[popovertarget="zoom"]').click();
  await expect(board.locator("#zoom .percent")).toHaveValue("200%");
});

test("a pinch from below ten percent restores its scale and position on return", {
  tag: ["@desktop", "@webkit"]
}, async ({ page }) => {
  const wide = { ...graph, issues: [issues[4], { ...issues[5], column: 150 }], edges: [] };
  const board = await visit(page, wide);
  const card = board.locator('[data-issue="i4"]');
  await expect(card).toBeVisible();
  await board.locator('[popovertarget="zoom"]').click();
  await board.getByRole("button", { name: "전체 맞춤" }).click();
  await page.keyboard.press("Escape");
  const before = await card.boundingBox();
  expect(before.width).toBeLessThan(10);

  const viewport = board.locator(".viewport");
  await viewport.dispatchEvent("wheel", {
    ctrlKey: true, clientX: before.x + 100, clientY: before.y, deltaY: -100 * Math.log(2),
  });
  const after = await card.boundingBox();
  expect(after.width).toBeCloseTo(before.width * 2, 1);
  expect(after.x).toBeLessThan(before.x - 95);

  const header = page.locator("caffold-bot-header");
  await header.getByRole("button", { name: "대화", exact: true }).click();
  await expect(board).toHaveCount(0);
  await header.getByRole("button", { name: "보드", exact: true }).click();
  await page.waitForFunction(() => window.__botBoardSource?.readyState === 1);
  await publish(page, wide);
  await expect(card).toBeVisible();
  expect(await card.boundingBox()).toEqual(after);
});

test("WebKit gesture scales are cumulative and stop at gesture end", {
  tag: ["@desktop", "@webkit"]
}, async ({ page }) => {
  const board = await visit(page);
  const card = board.locator('[data-issue="i4"]');
  await expect(card).toBeVisible();
  const before = await card.boundingBox();
  const clientX = Math.round(before.x + 32);
  const clientY = Math.round(before.y + 18);
  const gesture = (type, scale) => card.evaluate((el, init) => {
    const event = new MouseEvent(init.type, { ...init, bubbles: true, cancelable: true });
    Object.defineProperty(event, "scale", { value: init.scale });
    return el.dispatchEvent(event);
  }, { type, scale, clientX, clientY });
  expect(await gesture("gesturestart", 1)).toBe(false);
  await gesture("gesturechange", 1.25);
  await gesture("gesturechange", 1.5);
  await gesture("gestureend", 1.5);
  await gesture("gesturechange", 2);
  const after = await card.boundingBox();
  expect(after.width).toBeCloseTo(before.width * 1.5, 0);
  expect(Math.abs(after.x + (clientX - before.x) * 1.5 - clientX)).toBeLessThan(2);
  expect(Math.abs(after.y + (clientY - before.y) * 1.5 - clientY)).toBeLessThan(2);
});

test("the board slider drags continuously and steps from the released position", {
  tag: "@server-steady"
}, async ({ page }) => {
  const board = await visit(page);
  await expect(board.locator(".card").first()).toBeVisible();
  await board.locator('[popovertarget="zoom"]').click();
  const slider = board.getByRole("slider");
  const track = await slider.boundingBox();
  const middle = track.y + track.height / 2;

  await page.mouse.move(track.x + track.width / 2, middle);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width * 0.6, middle, { steps: 6 });
  const field = board.locator(".percent");
  await expect.poll(async () => parseFloat(await field.inputValue())).toBeGreaterThan(125);
  await page.mouse.up();
  expect(parseFloat(await field.inputValue())).toBeLessThan(150);

  await slider.press("ArrowRight");
  await expect(field).toHaveValue("150%");
  await slider.press("Home");
  await expect(field).toHaveValue("10%");
  await expect(board.getByRole("button", { name: "축소", exact: true })).toBeDisabled();
  await slider.press("End");
  await expect(field).toHaveValue("400%");
  await expect(board.getByRole("button", { name: "확대", exact: true })).toBeDisabled();
  await expect(slider).toBeFocused();
});

test(
  "changing the zoom and folding the same conversation preserve the viewport and draft",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const board = await visit(page);
    const origin = board.locator('[data-issue="i4"]');
    await expect(origin).toBeVisible();
    const tools = board.locator("caffold-board-tools");
    const open = tools.locator('[popovertarget="zoom"]');

    await open.focus();
    await open.press("Space");
    const input = tools.locator(".percent");
    await input.fill("150");
    await input.press("Enter");
    await expect(input).toHaveValue("150%");
    await tools.getByRole("button", { name: "축소", exact: true }).click();
    await expect(input).toHaveValue("125%");
    await tools.getByRole("button", { name: "확대", exact: true }).click();
    await tools.getByRole("slider").press("ArrowLeft");
    await expect(input).toHaveValue("125%");

    await input.fill("300");
    await input.press("Escape");
    await expect(input).toHaveValue("125%");
    await input.fill("invalid");
    await input.press("Enter");
    await expect(input).toHaveValue("125%");

    await input.fill("100%");
    await input.press("Enter");
    await tools.getByRole("button", { name: "원점 복귀" }).press("Space");
    await expect(input).toHaveValue("100%");
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
    const bounds = await origin.boundingBox();
    expect(bounds.width).toBe(208);

    const card = page.locator("caffold-bot-detail caffold-floating-conversation");
    const show = card.getByRole("button", { name: /대화 표시/ });
    await show.click();
    await emitTaskDetailBootstrap(page, detail);
    const draft = card.locator('textarea[name="prompt"]');
    await draft.fill("배포 전에 필요한 검수를 보드에 정리해 줘.");
    await captureReviewScreenshot(page, info, "chat");
    await card.getByRole("button", { name: /대화 접기/ }).click();
    await origin.click();
    await expect(board.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await show.click();
    await expect(draft).toHaveValue("배포 전에 필요한 검수를 보드에 정리해 줘.");
    await card.getByRole("button", { name: /대화 접기/ }).click();

    const header = page.locator("caffold-bot-header");
    await header.getByRole("button", { name: "대화", exact: true }).click();
    await expect(board).toHaveCount(0);
    await expect(page.locator('caffold-bot-detail textarea[name="prompt"]:visible')).toHaveValue(
      "배포 전에 필요한 검수를 보드에 정리해 줘.",
    );
  },
);

test(
  "a routing outage keeps issue cards and details usable",
  { tag: "@server-steady" },
  async ({ page }, info) => {
    const board = await visit(page, graph, "", true);
    await expect(board.getByText(/연결선을 그리지 못했습니다/)).toBeVisible();
    await expect(board.locator("caffold-board-minimap .box")).toHaveCount(9);
    await board.locator('[data-issue="i4"]').click();
    await expect(board.locator("caffold-content-dialog .body").getByRole("button", { name: /배포 전 통합 검수/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await captureReviewScreenshot(page, info, "library-error");
  },
);

test(
  "a long description follows the linked Task and schedules and scrolls with the connections",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page }, info) => {
    const description = [
      "## 사용하면서 발견한 점",
      "",
      `봇 메모리를 정리한 뒤 노트에서 폴더와 문서가 같은 색이라, 이름이 여럿 섞이면 어느 행을 펼치고 어느 행을 열어 읽을지 한눈에 구별하기 어려웠다. [0.35.0 마이너 릴리즈](${url}?issue=i0) 이후의 독립적인 검토 항목이다.`,
      "",
      "## 같은 목록으로 비교할 두 안",
      "",
      "- **A · 기존 Lucide에 색상 추가** — [Folder](https://lucide.dev/icons/folder)와 [Folder Open](https://lucide.dev/icons/folder-open)에만 테마별 강조색을 주고 [File Text](https://lucide.dev/icons/file-text)는 중립색으로 둔다. 기존 아이콘의 선과 모양은 유지한다.",
      "- **B · Pierre Icons의 SVG만 사용** — 마크다운 스트리밍에 쓰는 `@pierre/words`와 같은 Pierre의 [아이콘 모음](https://diffs.com/icons)과 [전용 저장소의 SVG 원본](https://github.com/pierrecomputer/vscode-icons/tree/main/svgs)을 확인했다. `@pierre/vscode-icons`의 `folder-duo.svg`, `folder-open-duo.svg`, `file-text-duo.svg`로 먼저 비교한다. [Trees](https://trees.software/)는 표현 참고용이다. Caffold의 기존 트리 컴포넌트와 조작 방식은 유지한다.",
      "",
      "## 확인할 장면",
      "",
      "1. 노트에 폴더와 확장자 없는 한글 제목이 함께 있는 화면을 기준으로 현재 모습과 두 안을 나란히 본다. 좁은 화면과 라이트·다크 모드에서 펼침, 선택, 포커스가 잘 구분되는지 확인한다.",
      "2. 노트는 `frontend/pages/(task-workspace)/notes/tree.ts`에서 제목을 파일명으로 넘긴다. 확장자가 없어도 노트임을 알아볼 수 있게 한다. 실제 파일은 봇 Files와 작업 Review에서 Git 상태색, 링크·잠금 아이콘과 섞이지 않는지 본다.",
      "3. `frontend/components/file-tree.ts` → `icons.ts`의 기존 아이콘 선택 경로를 기준으로 비교한다. Pierre 안은 필요한 SVG만 포함할 때 테마별 색 적용, [MIT 고지](https://github.com/pierrecomputer/vscode-icons/blob/main/LICENSE.md), 용량과 유지 비용을 확인한다.",
      "",
      "먼저 시안을 비교해 색상만으로 충분한지, 아이콘 교체가 더 읽기 쉬운지 함께 결정한다. 구현과 담당 Task는 미정이다.",
    ].join("\n");

    // Shorter than the description on every screen, so the dialog stops at
    // its greatest height.
    await page.setViewportSize({ width: page.viewportSize().width, height: 600 });
    const board = await visit(page);
    const next = { ...schedule, issueId: "i4", scheduleId: "next", name: "다음 테스트 ".repeat(8) };
    await page.evaluate(
      (data) => window.__botScheduleListSource.emit("workspace-schedule-list-snapshot", data),
      { workspaceId, schedules: [{ ...schedule, issueId: "i4" }, next] },
    );
    await page.route("**/api/workspaces/*/issues/i4", (r) =>
      r.fulfill({
        json: {
          ...graph,
          issues: [{ ...issues[4], labelIds: [], description }],
          edges: [{ sourceNodeId: closed[0].issueId, targetNodeId: "i4" }],
          neighbors: [closed[0]],
        },
      }),
    );

    await board.locator('[data-issue="i4"]').click();
    const body = board.locator("caffold-content-dialog .body");
    await expect(body.locator("caffold-markdown-preview p").last()).toHaveText(/담당 Task는 미정이다/);
    for (const name of [taskNames[4], schedule.name, next.name.trim()]) {
      await expect(body.getByRole("button", { name: new RegExp(name) })).toBeInViewport({ ratio: 1 });
    }
    expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
    const incoming = body.locator("section").filter({ hasText: "들어오는 연결" });
    await expect(incoming).toBeVisible();
    // One frame: the dialog is still moving into place as it opens.
    const gaps = await body.evaluate((el) => {
      const preview = el.querySelector("caffold-markdown-preview");
      const text = preview.shadowRoot.querySelector("article").getBoundingClientRect();
      return [
        text.top - preview.previousElementSibling.getBoundingClientRect().bottom,
        preview.nextElementSibling.getBoundingClientRect().top - text.bottom,
      ];
    });
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(0);

    await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    const row = incoming.getByRole("button", { name: new RegExp(closed[0].title) });
    await expect(row).toBeInViewport({ ratio: 1 });
    await captureReviewScreenshot(page, info, "long-description");
    await row.click();
    await expect(body.getByRole("button", { name: "영구 삭제" })).toBeVisible();
  },
);

test(
  "the linked Task and schedules lead the description, and a missing one leaves no space",
  { tag: "@server-steady" },
  async ({ page }) => {
    const board = await visit(page);
    const long = {
      ...schedule,
      issueId: "i5",
      scheduleId: "long",
      // Wider than the row even where Hangul falls back to narrow boxes, as in CI.
      name: "다음 테스트 ".repeat(40),
      recurrence: {
        frequency: "weekly",
        interval: 2,
        weekdays: ["MO", "WE", "FR", "SA", "SU"].map((day) => ({ day })),
        times: ["09:00", "13:30", "18:00", "22:15"],
      },
    };
    await page.evaluate(
      (data) => window.__botScheduleListSource.emit("workspace-schedule-list-snapshot", data),
      {
        workspaceId,
        schedules: [
          schedule,
          { ...schedule, issueId: "i5", scheduleId: "morning" },
          long,
          { ...schedule, issueId: "i5", scheduleId: "once", name: "출시 당일 최종 점검", recurrence: null },
        ],
      },
    );

    const answer = (n, change, data = graph) =>
      page.route(`**/api/workspaces/*/issues/i${n}`, (r) =>
        r.fulfill({
          json: {
            ...data,
            issues: [{ ...issues[n], description: "배포 전에 **언어별 결과**를 확인한다.", ...change }],
            neighbors: issues.filter((i) => i.issueId !== `i${n}`),
          },
        }),
      );
    await answer(8, { taskId: null }, {
      ...graph,
      edges: [...edges, { sourceNodeId: "i8", targetNodeId: "i6" }],
    });
    await answer(6, { taskId: null });
    await answer(7, { description: "" });

    const body = board.locator("caffold-content-dialog .body");

    const blocks = () =>
      body.evaluate((el) => {
        const gap = Number.parseFloat(getComputedStyle(el).rowGap);
        const children = [...el.children];
        return {
          names: children.map((child) =>
            child.localName === "caffold-markdown-preview"
              ? "description"
              : (child.querySelector("h4")?.textContent ?? child.className),
          ),
          separated: children.map((child) => getComputedStyle(child).borderTopWidth !== "0px"),
          // Layout offsets, so the replacing animation's scale does not count.
          gapless: children
            .slice(1)
            .map((child, i) => Math.abs(child.offsetTop - children[i].offsetTop - children[i].offsetHeight - gap) <= 1),
        };
      });

    const shows = async (n) => {
      await expect(body.getByRole("heading", { name: titles[n], exact: true })).toBeVisible();
      if (n === 7) await expect(body.locator("caffold-markdown-preview")).toHaveCount(0);
      else await expect(body.locator("caffold-markdown-preview p").first()).toBeVisible();
    };

    const follow = (direction, n) =>
      body.locator("section").filter({ hasText: direction }).getByRole("button", { name: new RegExp(titles[n]) }).click();

    const linkedTask = "연결된 작업";
    const linkedSchedules = "연결된 일정";
    const incoming = "들어오는 연결";
    const outgoing = "나가는 연결";

    await board.locator('[data-issue="i4"]').click();
    await shows(4);
    expect(await blocks()).toEqual({
      names: ["title", "badges", linkedTask, "description", incoming, outgoing],
      separated: [false, false, true, true, true, true],
      gapless: [true, true, true, true, true],
    });
    await expect(body.getByRole("button", { name: new RegExp(taskNames[4]) }).locator("caffold-board-task-state")).toHaveCount(1);

    await follow(outgoing, 5);
    await shows(5);
    expect(await blocks()).toEqual({
      names: ["title", "badges", linkedTask, linkedSchedules, "description", incoming, outgoing],
      separated: [false, false, true, true, true, true, true],
      gapless: [true, true, true, true, true, true],
    });
    const rows = body.locator("section").filter({ hasText: linkedSchedules }).getByRole("button");
    await expect(rows).toHaveCount(3);
    for (const summary of await rows.locator("small").allTextContents()) {
      expect(summary).toContain(task.title);
      expect(summary.split(" · ").at(-1)).not.toBe("");
    }
    expect(await rows.nth(1).locator(":scope > bdi").evaluate((el) => {
      const name = el.getBoundingClientRect(),
        summary = el.querySelector("small").getBoundingClientRect();
      return [summary.top - name.top > summary.height * 1.5, el.scrollWidth <= el.clientWidth];
    })).toEqual([true, true]);
    await expect(rows.nth(1)).toContainText(long.name.trim());

    await follow(outgoing, 8);
    await shows(8);
    expect(await blocks()).toEqual({
      names: ["title", "badges", linkedSchedules, "description", incoming, outgoing],
      separated: [false, false, true, true, true, true],
      gapless: [true, true, true, true, true],
    });

    await follow(outgoing, 6);
    await shows(6);
    expect(await blocks()).toEqual({
      names: ["title", "badges", "description", incoming, outgoing],
      separated: [false, false, false, true, true],
      gapless: [true, true, true, true],
    });

    await follow(outgoing, 7);
    await shows(7);
    expect(await blocks()).toEqual({
      names: ["title", "badges", linkedTask, incoming, outgoing],
      separated: [false, false, true, true, true],
      gapless: [true, true, true, true],
    });
  },
);

test(
  "the linked Task row in issue details opens its Task from an Action Hint",
  { tag: "@server-steady" },
  async ({ page }) => {
    const board = await visit(page);
    await board.locator('[data-issue="i5"]').click();
    const row = board.locator("caffold-content-dialog .body").getByRole("button", { name: new RegExp(taskNames[5]) });
    await expect(row).toBeVisible();

    await page.keyboard.press("f");
    const badge = actionHintDialog(page).getByLabel(taskNames[5]);
    await expect(badge).toBeVisible();
    await page.keyboard.type((await badge.getAttribute("data-action-hint-code")).toLowerCase());
    await expect(page).toHaveURL("/tasks/worker5");
  },
);

test(
  "an assigned bot leads the linked Task on its card and in issue details, and opens its conversation",
  { tag: "@server-steady" },
  async ({ page }, info) => {
    const data = assign(graph, {
      i3: { botId, taskId: null },
      i4: { botId: reviewer.botId },
    });
    const board = await visit(page, data);
    await answerAssigned(page, data);
    await page.route(`**/api/tasks/${reviewer.taskId}*`, (r) =>
      r.fulfill({
        json: { ...detail, taskId: reviewer.taskId, task: { ...task, ...reviewer } },
      }),
    );
    await publishBots(page, [lead, reviewer]);

    const links = (id) => board.locator(`[data-issue="${id}"] .link bdi`);
    await expect(links("i3")).toHaveText([task.title]);
    await expect(links("i4")).toHaveText([reviewer.title, taskNames[4]]);
    await expect(links("i5")).toHaveText([taskNames[5]]);
    await captureReviewScreenshot(page, info, "assigned-bot-board");

    await board.locator('[data-issue="i4"]').click();
    const body = board.locator("caffold-content-dialog .body");
    await expect(body.locator("h4")).toHaveText([
      "담당 봇",
      "연결된 작업",
      "들어오는 연결",
      "나가는 연결",
    ]);
    const row = body.getByRole("button", { name: new RegExp(reviewer.title) });
    await expect(row.locator("caffold-conversation-status-chip")).toHaveAttribute(
      "data-status",
      "running",
    );
    await captureReviewScreenshot(page, info, "assigned-bot-issue");

    await row.click();
    await expect(page).toHaveURL(`/bots/${reviewer.botId}`);
    await expect(board).toHaveCount(0);
    await expect(page.locator("caffold-bot-header")).toContainText(reviewer.title);
  },
);

test(
  "the assigned bot row in issue details opens its conversation from an Action Hint",
  { tag: "@server-steady" },
  async ({ page }) => {
    const data = assign(graph, { i5: { botId: reviewer.botId } });
    const board = await visit(page, data);
    await answerAssigned(page, data);
    await publishBots(page, [lead, reviewer]);
    await board.locator('[data-issue="i5"]').click();
    await expect(
      board.locator("caffold-content-dialog .body").getByRole("button", { name: new RegExp(reviewer.title) }),
    ).toBeVisible();

    await page.keyboard.press("f");
    const badge = actionHintDialog(page).getByLabel(reviewer.title);
    await expect(badge).toBeVisible();
    await page.keyboard.type((await badge.getAttribute("data-action-hint-code")).toLowerCase());
    await expect(page).toHaveURL(`/bots/${reviewer.botId}`);
  },
);

test(
  "an assigned bot follows the live bot list, and its departure leaves the linked Task",
  { tag: "@server-changes" },
  async ({ page }) => {
    const data = assign(graph, { i5: { botId: reviewer.botId } });
    const board = await visit(page, data);
    await answerAssigned(page, data);
    await publishBots(page, [lead, reviewer]);

    const card = board.locator('[data-issue="i5"]');
    const body = board.locator("caffold-content-dialog .body");
    await card.click();
    await expect(body.locator("h4").first()).toHaveText("담당 봇");

    await publishBots(page, [
      lead,
      { ...reviewer, ...canonicalTaskState("idle"), title: "접근성 검수", unseen: true },
    ]);
    await expect(card.locator(".link bdi")).toHaveText(["접근성 검수", taskNames[5]]);
    await expect(card.locator(".link").first().locator(".unseen")).toBeVisible();
    await expect(body.getByRole("button", { name: /접근성 검수/ }).locator(".unseen")).toBeVisible();

    await publishBots(page, [lead, { ...reviewer, title: "" }]);
    await expect(card.locator(".link bdi")).toHaveText(["새 봇", taskNames[5]]);
    await expect(body.getByRole("button", { name: /새 봇/ })).toBeVisible();

    await publishBots(page, [lead]);
    await expect(body.getByText("담당 봇", { exact: true })).toHaveCount(0);
    await expect(body.locator("h4").first()).toHaveText("연결된 작업");
    await expect(card.locator(".link bdi")).toHaveText([taskNames[5]]);
  },
);

test(
  "the closed issue and its confirmation use the same danger button and cancel returns focus",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }) => {
    const board = await visit(page, graph, "?issue=past0");
    const remove = board.locator("caffold-content-dialog .body").getByRole("button", { name: "영구 삭제" });
    const confirm = board.locator("caffold-form-dialog").getByRole("button", { name: "영구 삭제" });
    const deleted = [];
    page.on("request", (request) => {
      if (request.method() === "DELETE") deleted.push(request.url());
    });

    // Use layout sizes so the opening dialog's scale animation does not
    // change the size we read halfway through it.
    const appearance = (button) => button.evaluate((el) => {
      const style = getComputedStyle(el);
      return [
        style.backgroundColor, style.borderWidth, style.borderRadius, style.fontSize,
        el.offsetWidth, el.offsetHeight, getComputedStyle(el.querySelector("svg")).width,
      ];
    });
    await expect(remove).toBeVisible();
    const surface = await appearance(remove);
    await remove.click();
    await expect(confirm).toBeVisible();
    expect(await appearance(confirm)).toEqual(surface);
    await board.getByRole("button", { name: "취소" }).click();
    await expect(remove).toBeFocused();
    expect(deleted).toEqual([]);
  },
);

test("failed deletion leaves the closed issue readable", { tag: "@server-steady" }, async ({ page }) => {
  const board = await visit(page, graph, "?issue=past0");
  await page.route("**/api/workspaces/*/issues/past0", (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ status: 500, json: { error: { code: "internal_error" } } })
      : route.fallback(),
  );
  const remove = board.locator("caffold-content-dialog .body").getByRole("button", { name: "영구 삭제" });
  await remove.click();
  const confirm = board.locator("caffold-form-dialog");
  await confirm.getByRole("button", { name: "영구 삭제" }).click();
  await expect(confirm.getByRole("alert")).toBeVisible();
  await confirm.getByRole("button", { name: "취소" }).click();
  await expect(remove).toBeFocused();
});

test("a closed deep link rechecks a concurrent reopen and ignores a late response", {
  tag: "@server-steady"
}, async ({ page }) => {
  const board = await visit(page, graph, "?issue=past0");
  await board.getByRole("button", { name: "영구 삭제" }).click();
  const confirm = board.getByRole("button", { name: "취소" });
  await expect(confirm).toBeVisible();

  await page.route("**/api/workspaces/*/issues/past0", (r) =>
    r.fulfill({ json: { ...graph, issues: [{ ...issues[0], issueId: "past0" }], neighbors: [] } }),
  );
  await page.evaluate(
    (workspaceId) => window.__botBoardSource.emit("workspace-board-invalidated", { workspaceId }),
    workspaceId,
  );
  await expect(confirm).toBeHidden();
  await expect(board.getByRole("button", { name: "영구 삭제" })).toHaveCount(0);
  await expect(board.getByRole("button", { name: "보드에서 찾기" })).toBeVisible();

  await page.keyboard.press("Escape");
  const waiting = Promise.withResolvers();
  const response = Promise.withResolvers();
  await page.route("**/api/workspaces/*/issues/i4", async (r) => {
    waiting.resolve();
    await response.promise;
    await r.fulfill({ json: { ...graph, issues: [issues[4]], neighbors: [] } }).catch(() => {});
  });
  await board.locator('[data-issue="i4"]').click();
  await waiting.promise;
  await expect(board.getByRole("dialog")).toHaveCount(0);
  await board.locator('[data-issue="i5"]').click();
  response.resolve();
  await expect(board.locator("caffold-content-dialog .body").getByRole("button", { name: /프로덕션 배포/ })).toBeVisible();
});

test(
  "the closed issues heading stays put as rows scroll under it, clear of Tab and hints",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page, browserName }) => {
    const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    const board = await visit(page);
    const tools = board.locator("caffold-board-tools");
    const opener = tools.locator('[popovertarget="closed"]');
    const closed = tools.locator("#closed");
    const heading = closed.getByRole("heading", { name: "닫힌 이슈" });
    const rows = closed.locator(".closed");
    await opener.press("Enter");
    await expect(rows).toHaveCount(20);
    const rest = await pinnedBand(heading);
    expect(rest.covers).toBe(true);
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(23);
    await closed.evaluate((el) => (el.scrollTop = el.scrollHeight));
    expect(await pinnedBand(heading)).toEqual(rest);

    // Tab back to a row the heading partly covers brings it out below.
    await closed.evaluate((el) => {
      const bottom = el.querySelector("h3").getBoundingClientRect().bottom;
      const row = el.querySelectorAll(".closed")[5].getBoundingClientRect();
      el.scrollTop += row.top - bottom + 10;
    });
    await rows.nth(6).focus();
    await page.keyboard.press(`Shift+${tab}`);
    await expect(rows.nth(5)).toBeFocused();
    const band = await heading.boundingBox();
    expect((await rows.nth(5).boundingBox()).y).toBeGreaterThan(band.y + band.height);

    // A row with its middle behind the heading takes no hint.
    await closed.evaluate((el) => {
      const bottom = el.querySelector("h3").getBoundingClientRect().bottom;
      const row = el.querySelectorAll(".closed")[4].getBoundingClientRect();
      el.scrollTop += row.top - bottom + row.height * 0.75;
    });
    await page.keyboard.press("f");
    const hints = popoverActionHintDialog(page);
    await expect(hints.getByRole("button", { name: / — 이전 이슈 5$/ })).toBeVisible();
    await expect(hints.getByRole("button", { name: / — 이전 이슈 4$/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(hints).toBeHidden();
    await expect(closed).toBeHidden();
    await expect(opener).toBeFocused();
  },
);

test("a linked Task shows what it is doing over an unseen finish, and being archived over both", { tag: "@server-changes" }, async ({ page }) => {
  const linked = (state) => ({
    ...graph,
    tasks: graph.tasks.map((t, i) => (i === 1 ? { ...t, unseen: true, ...state } : t)),
  });
  const board = await visit(page, linked(canonicalTaskState("active", { activeFlags: ["waitingOnApproval"] })));
  const taskState = board.locator('[data-issue="i1"] caffold-board-task-state');
  const status = taskState.locator("caffold-conversation-status-chip");
  const unseen = taskState.locator(".unseen");

  await expect(status).toHaveAttribute("data-status", "waiting_for_approval");
  await expect(unseen).toHaveCount(0);

  await publish(page, linked({ backgroundWork: true }));
  await expect(status).toHaveAttribute("data-status", "background");
  await expect(unseen).toHaveCount(0);

  await publish(page, linked({}));
  await expect(unseen).toBeVisible();
  await expect(status).toHaveCount(0);

  await publish(page, linked({ ...canonicalTaskState("active"), archived: true }));
  await expect(taskState.locator(".sr-only")).toHaveText("보관된 작업");
  await expect(status).toHaveCount(0);
  await expect(unseen).toHaveCount(0);
});

test("a card waits for its one detail request, opens with the content and returns focus to the card", {
  tag: ["@server-changes", "@webkit"]
}, async ({ page }) => {
  const board = await visit(page);
  const card = board.locator('[data-issue="i4"]');
  const body = board.locator("caffold-content-dialog .body");
  const requested = [];
  const response = Promise.withResolvers();
  await page.route("**/api/workspaces/*/issues/i4", async (route) => {
    requested.push(route.request().url());
    await response.promise;
    await route.fallback();
  });

  await card.click();
  await expect.poll(() => requested.length).toBe(1);
  await expect(board.getByRole("dialog")).toHaveCount(0);

  response.resolve();
  await expect(body.locator("h3")).toHaveText(titles[4]);
  await expect(body.getByText("홈페이지와 영상", { exact: true })).toBeVisible();
  await expect(body.locator("caffold-loading-text")).toHaveCount(0);
  expect(requested).toHaveLength(1);

  await page.keyboard.press("Escape");
  await expect(board.getByRole("dialog")).toHaveCount(0);
  await expect(card).toBeFocused();
});

test("a failed detail opens with Retry, which reads the issue again", {
  tag: "@server-changes"
}, async ({ page }) => {
  const board = await visit(page);
  const body = board.locator("caffold-content-dialog .body");
  await page.route(
    "**/api/workspaces/*/issues/i4",
    (route) => route.fulfill({ status: 503, json: { error: { code: "unavailable" } } }),
    { times: 1 },
  );

  await board.locator('[data-issue="i4"]').click();
  await expect(body.getByRole("alert")).toHaveText("이슈를 불러오지 못했습니다.");
  await expect(body.locator("h3")).toHaveCount(0);

  await body.getByRole("button", { name: "다시 시도" }).click();
  await expect(body.locator("h3")).toHaveText(titles[4]);
  await expect(body.getByRole("alert")).toHaveCount(0);
});

test("a card whose issue is gone shows the board notice instead of a dialog", {
  tag: "@server-steady"
}, async ({ page }) => {
  const board = await visit(page);
  await page.route("**/api/workspaces/*/issues/i4", (route) =>
    route.fulfill({ status: 404, json: { error: { code: "issue_not_found" } } }),
  );

  await board.locator('[data-issue="i4"]').click();
  await expect(board.getByText("이 이슈를 찾을 수 없습니다.")).toBeVisible();
  await expect(board.getByRole("dialog")).toHaveCount(0);
});

test("leaving the board before a card's detail answers opens nothing on return", {
  tag: "@server-changes"
}, async ({ page }) => {
  const board = await visit(page);
  const header = page.locator("caffold-bot-header");
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  await page.route("**/api/workspaces/*/issues/i4", async (route) => {
    started.resolve(route.request());
    await response.promise;
    await route.fallback().catch(() => {});
  });

  await board.locator('[data-issue="i4"]').click();
  const held = await started.promise;

  const abandoned = page.waitForEvent("requestfailed", (request) => request === held);
  await header.getByRole("button", { name: "대화", exact: true }).click();
  await expect(board).toHaveCount(0);
  await abandoned;
  response.resolve();

  await header.getByRole("button", { name: "보드", exact: true }).click();
  await page.waitForFunction(() => window.__botBoardSource?.readyState === 1);
  await publish(page, graph);
  await expect(board.locator('[data-issue="i4"]')).toBeVisible();
  await expect(board.getByRole("dialog")).toHaveCount(0);
});

test(
  "the header tracks the controls through layout boundaries and status changes never reroute edges",
  { tag: "@desktop" },
  async ({ page }, info) => {
    const board = await visit(page);
    const card = board.locator('[data-issue="i4"]');
    await expect(card).toBeVisible();
    const wire = await board.locator(".wire").first().elementHandle();
    const before = await card.boundingBox();

    for (const status of ["idle", "active", "idle"]) {
      await publish(page, {
        ...graph,
        changedTaskId: "worker4",
        tasks: tasks.map((t, i) =>
          i === 4 ? { ...t, ...canonicalTaskState(status), title: status } : t,
        ),
      });
      await expect(card.getByText(status, { exact: true })).toBeVisible();
      expect((await card.boundingBox()).height).toBe(before.height);
      expect(await wire.evaluate((w) => w.isConnected)).toBe(true);
    }

    const header = page.locator("caffold-bot-header");
    await expect(header.getByRole("button", { name: "봇 정보", exact: true })).toBeVisible();
    const centers = (l) =>
      l.evaluateAll((elements) =>
        elements.map((e) => {
          const box = e.getBoundingClientRect();
          return Math.round(box.x + box.width / 2);
        }),
      );
    for (const width of [1065, 1064, 521, 520, 360, 844]) {
      await page.setViewportSize({ width, height: 704 });
      const expected = [];
      for (const name of ["자동화", "구독한 작업", "봇 정보"])
        expected.push(...(await centers(header.getByRole("button", { name, exact: true }))));
      expect(await centers(board.locator("button.tool[popovertarget]"))).toEqual(expected);
    }

    await page.emulateMedia({ reducedMotion: "reduce" });
    const swapped = issues.map((i) => (i.issueId === "i4" ? { ...i, row: -3, column: -2 } : i));
    await publish(page, {
      ...graph,
      issues: swapped,
      edges: [...edges, { sourceNodeId: "i5", targetNodeId: "i4" }],
    });
    await expect(board.locator(".wire")).toHaveCount(11);
    await expect(card).toHaveCSS("transition-duration", "0s");
    await board.locator('[popovertarget="zoom"]').click();
    await board.getByRole("button", { name: "전체 맞춤" }).click();
    await page.keyboard.press("Escape");
    await captureReviewScreenshot(page, info, "sparse");
  },
);

test(
  "keyboard scroll, zoom hints and a return to the board retain the view",
  { tag: ["@desktop", "@webkit"] },
  async ({ page }, info) => {
    const board = await visit(page);
    const viewport = board.locator(".viewport");
    const first = board.locator('[data-issue="i4"]');
    await expect(first).toBeVisible();

    await activateActionHintIntoPopover(page, "배율");
    const hints = popoverActionHintDialog(page);
    await expect(hints.getByRole("button", { name: /전체 맞춤/ })).toBeVisible();
    await captureReviewScreenshot(page, info, "hints");
    await page.keyboard.press("Escape");
    await expect(hints).toBeHidden();
    await page.keyboard.press("Escape");

    const zoom = board.locator('[popovertarget="zoom"]');
    await zoom.click();
    const field = board.locator(".percent");
    await field.fill("150");
    await field.press("Enter");
    await page.keyboard.press("Escape");
    await expect(field).toBeHidden();

    const left = () => viewport.evaluate((el) => el.scrollLeft);
    const top = () => viewport.evaluate((el) => el.scrollTop);
    const x = await left(),
      y = await top();
    await page
      .locator(".task-workspace-surface")
      .evaluate((el) => el.focus({ preventScroll: true }));
    await page.keyboard.press("s");
    await page.keyboard.press("l");
    await expect.poll(left).toBeGreaterThan(x);
    await page.keyboard.press("j");
    await expect.poll(top).toBeGreaterThan(y);
    await page.keyboard.press("Escape");

    await viewport.evaluate((el) => el.scrollTo({ left: 131, top: 168, behavior: "instant" }));
    await expect.poll(left).toBe(131);
    const header = page.locator("caffold-bot-header");
    await header.getByRole("button", { name: "대화", exact: true }).click();
    await expect(board).toHaveCount(0);
    await header.getByRole("button", { name: "보드", exact: true }).click();
    await page.waitForFunction(() => window.__botBoardSource?.readyState === 1);
    await publish(page, graph);
    await expect(first).toBeVisible();
    await expect.poll(left).toBe(131);
    await expect.poll(top).toBe(168);
    expect((await first.boundingBox()).width).toBe(312);
    await zoom.click();
    await expect(field).toHaveValue("150%");
    await expect(board.locator("#zoom").getByRole("button", { pressed: true })).toHaveCount(0);
  },
);

test(
  "a dense graph with reciprocal edges fits in view",
  { tag: ["@desktop", "@webkit"] },
  async ({ page }, info) => {
    const cells = Array.from({ length: 15 }, (_, i) => ({
      ...issues[i % 9],
      taskId: null,
      issueId: `i${i}`,
      row: Math.floor(i / 5) - 1,
      column: (i % 5) - 2,
      labelIds: [String(i % 6)],
    }));
    const pairs = [
      ...Array.from({ length: 14 }, (_, i) => [i, i + 1]),
      [1, 0],
      [5, 0],
      [10, 5],
      [14, 4],
      [3, 8],
      [8, 13],
    ];
    const links = pairs.map(([from, to]) => ({
      sourceNodeId: `i${from}`,
      targetNodeId: `i${to}`,
    }));

    const board = await visit(page, { ...graph, issues: cells, edges: links });
    await expect(board.locator(".wire")).toHaveCount(20);
    await expect(board.locator(".card")).toHaveCount(15);
    await board.locator('[popovertarget="zoom"]').click();
    await board.getByRole("button", { name: "전체 맞춤" }).click();
    await page.keyboard.press("Escape");
    for (const item of await board.locator(".card").all())
      await expect(item).toBeInViewport({ ratio: 0.99 });
    await captureReviewScreenshot(page, info, "dense");
  },
);

test(
  "cards lay out from the interface's reading start while each title keeps its direction",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }, info) => {
    const data = {
      ...graph,
      edges: [],
      issues: [
        { ...issues[0], row: 0, column: 0 },
        { ...issues[4], title: "مراجعة الترجمة النهائية!", row: 0, column: 1 },
        { ...issues[8], title: "v2.0 출시 (beta)!", row: 0, column: 2 },
      ],
    };
    const board = await visit(page, data);
    await expect(board.locator(".card .link")).toHaveCount(4);

    // Offsets from the reading start of each part's own row, whether the Task
    // state sits nearer the reading end, and where the last character of the
    // title sits within its text.
    const layout = () =>
      board.locator(".card").evaluateAll((cards) => {
        const rtl = document.documentElement.dir === "rtl";
        const start = (r) => (rtl ? -r.right : r.left);
        const end = (r) => (rtl ? -r.left : r.right);
        const box = (el) => el.getBoundingClientRect();
        // WebKit can round to -0, which toEqual tells apart from 0.
        const px = (n) => Math.round(n) + 0;

        return cards.map((card) => {
          const title = card.querySelector("strong bdi");
          const direction = getComputedStyle(title).direction;
          const lines = title.getClientRects();
          const last = lines[lines.length - 1];
          const text = document.createTreeWalker(title, NodeFilter.SHOW_TEXT).nextNode();
          const mark = document.createRange();
          mark.setStart(text, text.length - 1);
          mark.setEnd(text, text.length);
          const letter = mark.getBoundingClientRect();
          const task = card.querySelector(".link:not(.schedule)");
          const state = task
            .querySelector("caffold-board-task-state")
            .shadowRoot.querySelector("svg, caffold-conversation-status-chip");

          return {
            direction,
            title: px(start(lines[0]) - start(box(title.parentElement))),
            label: px(start(box(card.querySelector(".badge"))) - start(box(card.querySelector(".badges")))),
            icons: Array.from(card.querySelectorAll(".link"), (link) =>
              px(start(box(link.querySelector("svg"))) - start(box(link))),
            ),
            state: state
              ? end(box(task)) - end(box(state)) < start(box(state)) - start(box(task))
              : null,
            lastCharacter: px(direction === "rtl" ? letter.left - last.left : last.right - letter.right),
          };
        });
      });

    const expected = [
      { direction: "ltr", title: 0, label: 0, icons: [0], state: true, lastCharacter: 0 },
      { direction: "rtl", title: 0, label: 0, icons: [0], state: true, lastCharacter: 0 },
      { direction: "ltr", title: 0, label: 0, icons: [0, 0], state: null, lastCharacter: 0 },
    ];
    for (const locale of ["ko", "ar", "en"]) {
      await setPageDisplayLocale(page, locale);
      await expect.poll(layout).toEqual(expected);
    }
    await captureReviewScreenshot(page, info, "cards-rtl");
  },
);

test(
  "a task or schedule name in the other direction starts beside its icon and shows its start when clipped",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }) => {
    const arabic = { worker1: "مراجعة التصميم", worker2: "ترجمة الواجهة" };
    const long = { worker3: "모바일 앱 검수 ".repeat(8), worker4: "مراجعة الترجمة ".repeat(8) };
    const data = {
      ...listBoard,
      edges: [],
      tasks: tasks.map((task) => ({ ...task, title: arabic[task.taskId] ?? long[task.taskId] ?? task.title })),
      issues: [
        { ...issues[0], row: 0, column: 2 },
        { ...issues[1], row: 0, column: 3 },
        { ...issues[4], row: 0, column: 4 },
        { ...queue[8], listPosition: 0 },
        { ...queue[2], listPosition: 1 },
        { ...queue[3], listPosition: 2 },
      ],
    };
    const board = await visit(page, data);
    const names = board.locator(".link bdi, .connection bdi");
    await expect(names).toHaveCount(7);
    const clipped = [names.filter({ hasText: "모바일 앱 검수" }), names.filter({ hasText: "مراجعة الترجمة" })];

    // How far each name that fits sits from the reading-start edge of its
    // column, the side its icon is on.
    const fromIcon = () =>
      names.evaluateAll((els) => {
        const rtl = document.documentElement.dir === "rtl";
        // WebKit can round to -0, which toEqual tells apart from 0.
        const px = (n) => Math.round(n) + 0;

        return Object.fromEntries(
          els.filter((name) => name.scrollWidth <= name.clientWidth).map((name) => {
            const range = document.createRange();
            range.selectNodeContents(name);
            const text = range.getBoundingClientRect();
            const column = name.getBoundingClientRect();
            return [name.textContent, px(rtl ? column.right - text.right : text.left - column.left)];
          }),
        );
      });

    const expected = {
      [taskNames[0]]: 0,
      [arabic.worker1]: 0,
      [taskNames[8]]: 0,
      [schedule.name]: 0,
      [arabic.worker2]: 0,
    };
    for (const locale of ["ko", "ar", "en"]) {
      await setPageDisplayLocale(page, locale);
      await expect.poll(fromIcon).toEqual(expected);
      for (const name of clipped) expect(await name.evaluate(truncatedAtEnd)).toBe(true);
    }
  },
);

test("a missing issue and a deleted issue leave the board available", {
  tag: "@server-steady"
}, async ({ page }) => {
  const board = await visit(page, graph, "?issue=unknown");
  await expect(board.getByText("이 이슈를 찾을 수 없습니다.")).toBeVisible();

  await board.locator('[popovertarget="closed"]').click();
  await board.locator(".closed").first().click();
  await board.getByRole("button", { name: "영구 삭제", exact: true }).click();
  const deleted = page.waitForRequest(
    (r) => r.method() === "DELETE" && r.url().endsWith("/issues/past0"),
  );
  await board
    .locator("caffold-form-dialog")
    .getByRole("button", { name: "영구 삭제", exact: true })
    .click();
  await deleted;
  await expect(board.getByRole("dialog")).toHaveCount(0);
  await expect(board.locator(".card")).toHaveCount(9);
});

test("an issue link in Markdown returns to the moved card even at the same URL", { tag: "@server-steady" }, async ({ page }) => {
  const board = await visit(page, graph, "?issue=i4");
  const card = board.locator('[data-issue="i4"]');
  await expect(card).toBeVisible();
  await page.route("**/api/workspaces/*/issues/i4", (request) => request.fulfill({
    json: { ...graph, issues: [{ ...issues[4], description: `[검수 위치](${url}?issue=i4)` }], neighbors: [] },
  }));
  const distance = () => card.evaluate(el => {
    const box = el.getBoundingClientRect();
    const parent = el.closest(".viewport").getBoundingClientRect();
    return Math.abs(box.x + box.width / 2 - parent.x - parent.width / 2);
  });
  await expect.poll(distance).toBeLessThan(2);

  await publish(page, {...graph, issues: issues.map((issue, i) => i === 4 ? {...issue, column: -1} : i === 3 ? {...issue, column: 0} : issue)});
  await expect.poll(distance).toBeCloseTo(248, 0);
  await card.click();
  await board.locator("caffold-content-dialog .body").getByRole("link", { name: "검수 위치" }).click();
  await expect(board.getByRole("dialog")).toBeHidden();
  await expect.poll(distance).toBeLessThan(2);
  await expect(page).toHaveURL(url + "?issue=i4");
});

test("a board retry preserves the last graph and ignores the previous channel", { tag: "@server-steady" }, async ({ page }) => {
  const board = await visit(page);
  await expect(board.locator(".card").first()).toBeVisible();
  await page.evaluate(() => {
    window.__failedBoard = window.__botBoardSource;
    window.__failedBoard.emitChannelError();
  });
  const retry = board.getByRole("button", {name: "다시 시도"});
  await expect(retry).toBeVisible();
  await expect(board.locator(".card")).toHaveCount(9);
  await retry.click();
  await page.waitForFunction(() => window.__botBoardSource !== window.__failedBoard && window.__botBoardSource?.readyState === 1);
  await publish(page, {
    workspaceId, labelSections: [], lists: [], boxes: [], issues: [], labels: [], tasks: [], edges: [],
  });
  await page.evaluate(data => window.__failedBoard.emit("workspace-board-snapshot", data), graph);
  await expect(board.getByText("열린 이슈가 없습니다.")).toBeVisible();
  await expect(retry).toBeHidden();
});

test(
  "the minimap and its pressed button start on Back's edge in either reading direction and leave a toolbar gap before the count",
  { tag: "@all-viewports" },
  async ({ page }, info) => {
    // Keep Back above the board for both mouse and touch layouts.
    const phone = info.project.name === "phone";
    if (!phone) await page.setViewportSize({ width: 844, height: 390 });
    const board = await visit(page);
    const map = board.locator("caffold-board-minimap");
    await expect(map.locator(".view")).toBeVisible();

    const back = page.locator(".task-workspace-back");
    const face = (button) => {
      const box = button.getBoundingClientRect();
      const surface = getComputedStyle(button, "::before");
      return {
        left: box.left + parseFloat(surface.left),
        right: box.right - parseFloat(surface.right),
      };
    };
    const start = phone ? (await back.locator("svg").boundingBox()).x : (await back.evaluate(face)).left;
    const toggle = board.getByRole("button", { name: "미니맵" });
    const pressed = await toggle.evaluate(face);
    expect(pressed.left).toBeCloseTo(start, 1);
    expect((await map.boundingBox()).x).toBeCloseTo(start, 1);

    const closed = await board.locator('[popovertarget="closed"]').evaluate(face);
    const labels = await board.locator('[popovertarget="layers"]').evaluate(face);
    const count = board.locator("caffold-board-tools .count");
    const before = await count.boundingBox();
    expect(before.x - pressed.right).toBeCloseTo(labels.left - closed.right, 1);

    await toggle.click();
    await expect(map).toHaveCount(0);
    expect(await toggle.evaluate(face)).toEqual(pressed);
    expect(await count.boundingBox()).toEqual(before);

    await toggle.click();
    await expect(map.locator(".view")).toBeVisible();
    await setPageDisplayLocale(page, "ar");
    const mirrored = await board.getByRole("button", { name: "الخريطة المصغّرة" }).evaluate(face);
    const icon = await back.locator("svg").boundingBox();
    const end = phone ? icon.x + icon.width : (await back.evaluate(face)).right;
    expect(mirrored.right).toBeCloseTo(end, 1);
    const frame = await map.boundingBox();
    expect(frame.x + frame.width).toBeCloseTo(end, 1);
  },
);

test(
  "the minimap follows the canvas and preserves the original paths and card proportions",
  { tag: "@all-viewports" },
  async ({ page }, info) => {
    const board = await visit(page);
    const map = board.locator("caffold-board-minimap");
    await expect(map.locator("path")).toHaveCount(edges.length);
    const paths = await board
      .locator(".wire")
      .evaluateAll((w) => w.map((e) => e.getAttribute("d")));
    expect(await map.locator("path").evaluateAll((w) => w.map((e) => e.getAttribute("d")))).toEqual(
      paths,
    );

    const card = board.locator(".card").first();
    const shape = map.locator(".box").first();
    await expect(shape).toHaveAttribute("width", "208");
    await expect(shape).toHaveAttribute(
      "height",
      String(await card.evaluate((e) => e.offsetHeight)),
    );
    const label = card.locator(".badge").first();
    const pill = map.locator(".pill").first();
    await expect(pill).toHaveAttribute("width", String(await label.evaluate((e) => e.offsetWidth)));
    await expect(pill).toHaveCSS("fill", await label.evaluate((e) => getComputedStyle(e).color));
    await expect(map.locator(".link-row")).toHaveCount(10);

    await expect(map).toHaveCSS("opacity", "1");
    await expect(map).toHaveCSS("backdrop-filter", "blur(10px)");
    await expect(map).toHaveCSS("background-color", "rgba(242, 244, 246, 0.36)");
    const area = await board.locator(".viewport").boundingBox();
    const frame = await map.boundingBox();
    const margin = frame.x - area.x;
    expect(margin).toBeCloseTo(frame.y - area.y, 1);
    expect(frame.width).toBe(
      Math.max(128, Math.min(192, 2 * Math.round(Math.min(area.width / 8, area.height / 4) / 2))),
    );
    expect(frame.height / frame.width).toBeGreaterThanOrEqual(0.75);
    expect(frame.height / frame.width).toBeLessThanOrEqual(1.25);
    await captureReviewScreenshot(page, info, "minimap");

    await page.locator("html").evaluate((e) => (e.dataset.theme = "dark"));
    await expect(map).toHaveCSS("background-color", "rgba(72, 76, 80, 0.36)");
    await expect(pill).toHaveCSS("fill", await label.evaluate((e) => getComputedStyle(e).color));
    await captureReviewScreenshot(page, info, "minimap-dark");
  },
);

test(
  "a minimap click recenters and dragging the visible area keeps its grab point at 125%",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page, hasTouch }, info) => {
    const board = await visit(page);
    const map = board.locator("caffold-board-minimap");
    await expect(map.locator(".view")).toBeVisible();
    await board.locator('[popovertarget="zoom"]').click();
    const input = board.locator(".percent");
    await input.fill("125");
    await input.press("Enter");
    await page.keyboard.press("Escape");
    await expect(input).toBeHidden();
    const key = `caffold:bot-board:${workspaceId}`;
    const view = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
    const before = await view();
    expect(before.zoom).toBe(1.25);

    const visible = map.locator(".view");
    const box = await visible.boundingBox();
    const x = Math.round(box.x + box.width / 2 - 6);
    const y = Math.round(box.y + box.height / 2 - 3);
    const scale = await map
      .locator(".box")
      .first()
      .evaluate((el) => el.getScreenCTM().a);
    if (hasTouch) {
      await page.touchscreen.tap(x, y);
    } else {
      await page.mouse.click(x, y);
    }
    const clicked = await view();
    expect(clicked.zoom).toBe(1.25);
    expect(clicked.x).toBeLessThan(before.x);
    await expect(board.getByRole("dialog")).toHaveCount(0);

    const start = await visible.boundingBox();
    const grabX = Math.round(start.x + start.width / 3);
    const grabY = Math.round(start.y + start.height / 3);
    if (hasTouch) {
      const client = await page.context().newCDPSession(page);
      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: grabX, y: grabY }],
      });
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: grabX + 18, y: grabY + 8 }],
      });
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await client.detach();
    } else {
      await page.mouse.move(grabX, grabY);
      await page.mouse.down();
      await page.mouse.move(grabX + 2, grabY);
      expect(await view()).toEqual(clicked);
      await page.mouse.move(grabX + 18, grabY + 8);
      await page.mouse.up();
    }
    const moved = await view();
    expect(moved.zoom).toBe(1.25);
    expect((moved.x - clicked.x) * scale).toBeCloseTo(18, 0);
    expect((moved.y - clicked.y) * scale).toBeCloseTo(8, 0);
    await expect(board.getByRole("dialog")).toHaveCount(0);
    await captureReviewScreenshot(page, info, "minimap-moved");
  },
);

test("a late scroll from a detached board cannot overwrite the view saved on exit", {
  tag: ["@server-changes", "@webkit"]
}, async ({ page }) => {
  const board = await visit(page);
  const viewport = board.locator(".viewport");
  const card = board.locator('[data-issue="i4"]');
  await expect(card).toBeVisible();
  const key = `caffold:bot-board:${workspaceId}`;
  const saved = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
  await viewport.evaluate((el) => el.scrollBy(80, 0));
  await expect.poll(saved).toMatchObject({ x: 184, zoom: 1 });
  const view = await saved();
  const position = await card.boundingBox();
  const previous = await viewport.elementHandle();

  // Require the exit itself to save the view before a queued scroll arrives.
  await page.evaluate((key) => localStorage.removeItem(key), key);
  await publish(page, { ...graph, issues: [], edges: [] });
  await expect(viewport).toHaveCount(0);
  expect(await saved()).toEqual(view);
  await previous.evaluate((el) => el.dispatchEvent(new Event("scroll")));
  expect(await saved()).toEqual(view);

  await publish(page, graph);
  await expect(card).toBeVisible();
  await expect.poll(() => card.boundingBox()).toEqual(position);
});

test("a connected board saves a scroll to the top left corner", {
  tag: ["@server-steady", "@webkit"]
}, async ({ page }) => {
  const board = await visit(page);
  await expect(board.locator('[data-issue="i4"]')).toBeVisible();
  await board.locator(".viewport").evaluate((el) => el.scrollTo(0, 0));
  const key = `caffold:bot-board:${workspaceId}`;
  await expect
    .poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key))
    .toEqual({ x: -248, y: -160, zoom: 1 });
});

test("the minimap remembers a choice through empty states and tab switches without overwriting the view", {
  tag: ["@server-changes", "@webkit"]
}, async ({ page }) => {
  const board = await visit(page);
  const map = board.locator("caffold-board-minimap");
  const button = board.getByRole("button", { name: "미니맵" });
  await expect(map.locator(".box")).toHaveCount(9);
  const key = `caffold:bot-board:${workspaceId}`;
  const saved = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
  await button.press("ArrowRight");
  await expect.poll(saved).toMatchObject({ x: 184, zoom: 1 });
  const view = await saved();
  await button.press("Space");
  await expect(map).toHaveCount(0);
  await expect(button).toHaveAttribute("aria-pressed", "false");
  expect(await saved()).toEqual(view);

  await publish(page, { ...graph, issues: [], edges: [] });
  await expect(button).toBeDisabled();
  await publish(page, graph);
  await expect(button).toBeEnabled();
  await expect(map).toHaveCount(0);

  const header = page.locator("caffold-bot-header");
  await header.getByRole("button", { name: "대화", exact: true }).click();
  await expect(board).toHaveCount(0);
  await header.getByRole("button", { name: "보드", exact: true }).click();
  await page.waitForFunction(() => window.__botBoardSource?.readyState === 1);
  await publish(page, graph);
  await expect(button).toBeEnabled();
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await button.press("Enter");
  await expect(map.locator(".box")).toHaveCount(9);
  await expect(button).toBeFocused();
  expect(await saved()).toEqual(view);
});

test(
  "the minimap shares the keyboard with board menus and suppresses only the covered card hints",
  { tag: ["@desktop", "@webkit"] },
  async ({ page }, info) => {
    const board = await visit(page);
    const toggle = board.getByRole("button", { name: "미니맵", exact: true });
    const map = board.locator("caffold-board-minimap");
    await expect(map.locator(".box")).toHaveCount(9);

    await board.locator('[popovertarget="layers"]').press("Enter");
    await expect(board.locator("#layers")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(board.locator("#layers")).toBeHidden();
    await expect(map).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(toggle).toBeFocused();
    await expect(map).toHaveCount(0);
    await activateActionHint(page, "미니맵");
    await expect(map.locator(".view")).toBeVisible();

    const viewport = board.locator(".viewport");
    const first = board.locator('[data-issue="i0"]');
    const area = await viewport.boundingBox();
    const rect = await first.boundingBox();
    await viewport.evaluate((el, { x, y }) => el.scrollBy(x, y), {
      x: rect.x - area.x - 30,
      y: rect.y - area.y - 30,
    });
    await expect.poll(async () => Math.round((await first.boundingBox()).x - area.x)).toBe(30);
    const hints = await enterActionHints(page);
    await expect(hints.getByLabel(titles[1])).toBeVisible();
    await expect(hints.getByLabel(titles[0])).toHaveCount(0);
    await captureReviewScreenshot(page, info, "minimap-hints");
    await page.keyboard.press("Escape");
    await expect(map).toBeVisible();
    await toggle.click();
    const uncovered = await enterActionHints(page);
    await expect(uncovered.getByLabel(titles[0])).toBeVisible();
  },
);

test(
  "the floating conversation suppresses only the board hints under its card or button",
  { tag: "@desktop" },
  async ({ page }, info) => {
    const board = await visit(page);
    const conversation = page.locator("caffold-bot-detail caffold-floating-conversation");
    const show = conversation.getByRole("button", { name: "대화 표시", exact: true });
    const card = conversation.locator(".floating-conversation-card");
    const issue = (n) => board.locator(`[data-issue="i${n}"]`);
    await expect(issue(8)).toBeVisible();
    await show.click();
    await expect(card).toBeVisible();
    // Place the right column under the conversation at this grid pitch.
    const panel = await card.boundingBox();
    const middle = await issue(5).boundingBox();
    await board.locator(".viewport").evaluate((el, dx) => el.scrollBy(dx, 0), middle.x - panel.x - 12);
    // The card lies over the last column's middle card and the bottom of its
    // first; the column beside them stays clear.
    expect(await overlap(card, issue(5))).toBe("inside");
    expect(await overlap(card, issue(2))).toBe("partly");
    expect(await overlap(card, issue(4))).toBe("clear");
    const hints = await enterActionHints(page);
    await expect(hints.getByLabel(titles[4])).toBeVisible();
    await captureReviewScreenshot(page, info, "floating-conversation-hints");
    await expect(hints.getByLabel(titles[5])).toHaveCount(0);
    await expect(hints.getByLabel(titles[2])).toHaveCount(0);
    await expect(hints.getByRole("button", { name: / — 대화 접기$/ })).toBeVisible();
    await expect(hints.getByRole("button", { name: / — 대화 창 크기 조절$/ })).toBeVisible();
    await page.keyboard.type(
      (await hints.getByLabel(titles[4]).getAttribute("data-action-hint-code")).toLowerCase(),
    );
    const body = board.locator("caffold-content-dialog .body");
    await expect(body.locator("h3")).toHaveText(titles[4]);
    await page.keyboard.press("Escape");
    await expect(board.getByRole("dialog")).toHaveCount(0);

    // A smaller card uncovers the card it no longer reaches.
    await conversation.getByRole("button", { name: "대화 창 크기 조절" }).focus();
    for (let step = 0; step < 3; step++) await page.keyboard.press("Shift+ArrowDown");
    await expect.poll(async () => (await card.boundingBox()).height).toBe(320);
    expect(await overlap(card, issue(2))).toBe("clear");
    expect(await overlap(card, issue(5))).toBe("partly");
    const resized = await enterActionHints(page);
    await expect(resized.getByLabel(titles[2])).toBeVisible();
    await expect(resized.getByLabel(titles[5])).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(resized).toBeHidden();

    // Folded, only the round button covers the board.
    await conversation.getByRole("button", { name: /대화 접기/ }).click();
    await expect(card).toBeHidden();
    const folded = await enterActionHints(page);
    await expect(folded.getByLabel(titles[5])).toBeVisible();
    await expect(folded.getByLabel(titles[8])).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(folded).toBeHidden();

    const viewport = board.locator(".viewport");
    const spot = await show.boundingBox();
    const rect = await issue(8).boundingBox();
    await viewport.evaluate((el, { x, y }) => el.scrollBy(x, y), {
      x: rect.x - (spot.x - 120),
      y: rect.y - (spot.y - 80),
    });
    await expect.poll(() => overlap(show, issue(8))).toBe("partly");
    expect(await overlap(show, issue(5))).toBe("clear");
    const button = await enterActionHints(page);
    await expect(button.getByLabel(titles[5])).toBeVisible();
    await captureReviewScreenshot(page, info, "folded-conversation-hints");
    await expect(button.getByLabel(titles[8])).toHaveCount(0);
    await expect(button.getByRole("button", { name: / — 대화 표시$/ })).toBeVisible();
  },
);

// How much of `target` the box of `cover` lies over.
async function overlap(cover, target) {
  const [a, b] = await Promise.all([cover.boundingBox(), target.boundingBox()]);
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return "clear";
  return width >= b.width && height >= b.height ? "inside" : "partly";
}

test("a map with a distant card excludes the empty origin, then tracks a live expansion above it", {
  tag: "@server-changes"
}, async ({ page }) => {
  const distant = { ...issues[4], row: -50, column: 120 };
  const board = await visit(page, { ...graph, issues: [distant], edges: [] });
  const map = board.locator("caffold-board-minimap");
  const region = map.locator(".view");
  const box = map.locator(".box").first();
  await expect(box).toBeVisible();
  expect((await box.boundingBox()).width).toBeGreaterThan(90);
  await expect(region).toBeHidden();
  await map.locator("svg").click();
  await expect(region).toBeVisible();

  const card = board.locator('[data-issue="i4"]');
  const relativeCenter = () =>
    card.evaluate((c) => {
      const b = c.getBoundingClientRect(),
        v = c.closest(".viewport").getBoundingClientRect();
      return Math.round(b.y + b.height / 2 - v.y - v.height / 2);
    });
  await expect.poll(async () => Math.abs(await relativeCenter())).toBeLessThan(3);
  const before = await relativeCenter();

  await publish(page, {
    ...graph,
    issues: [distant, { ...issues[2], column: 120, row: -60 }],
    edges: [],
  });
  await expect(map.locator(".box")).toHaveCount(2);
  await expect.poll(relativeCenter).toBe(before);
  const lower = await box.boundingBox();
  const upper = await map.locator(".box").last().boundingBox();
  expect(upper.y + upper.height).toBeLessThan(lower.y);
  expect((await region.boundingBox()).y).toBeGreaterThan(upper.y);
});

test("a live color change updates map labels without replacing paths, and scrolling moves only the outline", {
  tag: "@server-changes"
}, async ({ page }) => {
  const board = await visit(page);
  const map = board.locator("caffold-board-minimap");
  const wire = map.locator("path").first();
  const before = await wire.getAttribute("d");
  const original = await wire.elementHandle();
  const pill = map.locator(".pill").first();
  const color = await pill.evaluate((e) => getComputedStyle(e).fill);
  const region = map.locator(".view");

  await publish(page, {
    ...graph,
    labels: labels.map((l, i) => (i === 0 ? { ...l, color: "red" } : l)),
  });
  await expect(pill).not.toHaveCSS("fill", color);
  const label = board.locator('[data-issue="i0"] .badge');
  await expect(pill).toHaveCSS("fill", await label.evaluate((e) => getComputedStyle(e).color));

  const y = await region.getAttribute("y");
  await board.locator(".viewport").evaluate((el) => el.scrollBy(0, 210));
  await expect(region).not.toHaveAttribute("y", y);
  await expect(wire).toHaveAttribute("d", before);
  expect(await original.evaluate((el) => el.isConnected)).toBe(true);
});

test("tabbing to a card hidden under the map reveals it and returning from its detail keeps the view", {
  tag: ["@desktop", "@webkit"]
}, async ({ page, browserName }) => {
  const extra = { ...issues[3], issueId: "far", column: 8, row: 8 };
  const board = await visit(page, { ...graph, issues: [...issues, extra] });
  const map = board.locator("caffold-board-minimap");
  await expect(map.locator(".view")).toBeVisible();
  await board.locator('[popovertarget="zoom"]').click();
  const percent = board.locator(".percent");
  await percent.fill("50");
  await percent.press("Enter");
  await page.keyboard.press("Escape");

  const first = board.locator('[data-issue="i0"]');
  await board.locator('[data-issue="i1"]').focus();
  const rect = await first.boundingBox();
  const frame = await map.boundingBox();
  await board
    .locator(".viewport")
    .evaluate((el, [x, y]) => el.scrollBy(x, y), [rect.x - frame.x - 4, rect.y - frame.y - 8]);
  const covered = async () => {
    const box = await first.boundingBox();
    return box.x + box.width < frame.x + frame.width && box.y + box.height < frame.y + frame.height;
  };
  await expect.poll(covered).toBe(true);

  const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  await page.keyboard.press(`Shift+${tab}`);
  await expect(first).toBeFocused();
  await expect.poll(covered).toBe(false);

  const after = await first.boundingBox();
  await page.keyboard.press("Enter");
  await expect(board.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(first).toBeFocused();
  expect(await first.boundingBox()).toEqual(after);
});

test("the minimap draws card and list titles from the new reading start after a language switch", {
  tag: "@server-steady"
}, async ({ page }) => {
  const board = await visit(page, {
    ...listBoard,
    edges: [],
    issues: [{ ...issues[0], row: 0, column: 2 }, { ...queue[1], listPosition: 0 }],
  });
  const map = board.locator("caffold-board-minimap");
  await expect(map.locator(".list .bar")).not.toHaveCount(0);

  // Whether the first title bar of the card and of the list row is nearer the
  // reading-start edge of its panel than the other edge.
  const fromStart = () =>
    map.evaluate((el) => {
      const rtl = document.documentElement.dir === "rtl";
      const root = el.shadowRoot;
      const card = root.querySelector("g:not(.list) > .box");
      const row = root.querySelector(".list svg");
      return [
        [card.parentElement.querySelector(".bar"), Number(card.getAttribute("width"))],
        [row.querySelector(".bar"), Number(row.getAttribute("width"))],
      ].map(([bar, width]) => {
        const left = Number(bar.getAttribute("x"));
        const right = width - left - Number(bar.getAttribute("width"));
        return rtl ? right < left : left < right;
      });
    });

  await expect.poll(fromStart).toEqual([true, true]);
  await setPageDisplayLocale(page, "ar");
  await expect.poll(fromStart).toEqual([true, true]);
  await setPageDisplayLocale(page, "en");
  await expect.poll(fromStart).toEqual([true, true]);
});

const boxes = [
  { boxId: "build", name: "구현 및 검증", color: "blue" },
  { boxId: "review", name: "앱 검수 대기", color: "amber" },
  { boxId: "merge", name: "메인 병합 대기", color: "violet" },
].map((b, position) => ({ ...b, position, path: `${url}?box=${b.boxId}` }));

// Compare the flanking icons and count or empty state with the first line of the name.
function boxRowOffsets(row) {
  const name = row.querySelector("bdi");
  const center = name.getBoundingClientRect().top + parseFloat(getComputedStyle(name).lineHeight) / 2;
  const parts = row.querySelectorAll("svg, bdi + span");
  return Array.from(parts, (part) => {
    const rect = part.getBoundingClientRect();
    return Math.round(Math.abs(rect.top + rect.height / 2 - center));
  });
}

test(
  "box frames and paths follow membership without moving the reader",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }, info) => {
    const data = {
      ...graph,
      boxes,
      issues: issues.map((i, n) => ({
        ...i,
        boxId: n === 3 || n === 4 ? "build" : n === 5 ? "review" : null,
      })),
    };

    const board = await visit(page, data);
    const map = board.locator("caffold-board-minimap");
    const build = board.locator('[data-box="build"]');
    const review = board.locator('[data-box="review"]');
    await expect(build).toBeVisible();
    await expect(map.locator(".frame")).toHaveCount(2);
    await expect(map.locator(".frame").first()).toHaveAttribute("width", "480");
    await expect(map.locator(".frame").last()).toHaveAttribute("width", "232");
    await expect(map.locator("text,button")).toHaveCount(0);
    const wire = board.locator(".wire").first();
    const node = await wire.elementHandle();
    const path = await wire.getAttribute("d");
    const card = board.locator('[data-issue="i4"]');
    const before = await card.boundingBox();
    await captureReviewScreenshot(page, info, "box-before");

    await card.click();
    const dialog = board.locator("caffold-issue-dialog");
    await expect(dialog.locator(".membership")).toHaveText("구현 및 검증");
    const moved = {
      ...data,
      issues: data.issues.map((i) => (i.issueId === "i4" ? { ...i, boxId: "review" } : i)),
    };
    await publish(page, moved);
    await expect(dialog.locator(".membership")).toHaveText("앱 검수 대기");
    await expect(map.locator(".frame").first()).toHaveAttribute("width", "232");
    await expect(map.locator(".frame").last()).toHaveAttribute("width", "480");
    // The wider gap moves with the boundary between the two boxes.
    await expect(wire).not.toHaveAttribute("d", path);
    expect(await node.evaluate((el) => el.isConnected)).toBe(false);
    await page.keyboard.press("Escape");
    await expect(board.getByRole("dialog")).toBeHidden();
    expect(await card.boundingBox()).toEqual(before);
    await captureReviewScreenshot(page, info, "box-after");

    await board.getByRole("button", { name: "라벨, 박스 및 리스트" }).click();
    const panel = board.locator("#layers");
    await panel.getByRole("button", { name: "박스", exact: true }).click();
    await expect(panel.locator(".box-row").nth(1)).toContainText("2");
    await publish(page, {
      ...moved,
      boxes: boxes.map((b) => (b.boxId === "review" ? { ...b, name: "폰 검수", color: "red" } : b)),
    });
    await expect(review).toHaveText("폰 검수");
    await expect(panel.locator(".box-row").nth(1)).toContainText("폰 검수");
    await expect(map.locator(".frame").last()).toHaveAttribute("style", /board-label-red/);
    await expect(build).toHaveText("구현 및 검증");
    await page.keyboard.press("Escape");

    await publish(page, { ...moved, boxes: [], issues });
    await expect(board.locator(".world .frame")).toHaveCount(0);
    await expect(map.locator(".frame")).toHaveCount(0);
    expect(await card.boundingBox()).toEqual(before);
    await board.locator('[popovertarget="layers"]').click();
    await panel.getByRole("button", { name: "박스", exact: true }).click();
    await expect(panel.getByText("아직 박스가 없습니다.")).toBeVisible();
  },
);

test(
  "box links, labels, title tabs and details find one frame and leave the full board fit intact",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const data = {
      ...graph,
      boxes,
      edges: [],
      issues: [
        { ...issues[4], title: "미니맵으로 위치 확인하기", boxId: "review" },
        { ...issues[5], title: "iPhone에서 플로팅 대화 버튼 확인", boxId: "review", column: 2 },
        { ...issues[3], column: -4, boxId: "build" },
      ],
    };

    const board = await visit(page, data, "?box=review");
    const frame = board
      .locator(".world .frame")
      .filter({ has: page.locator('[data-box="review"]') });
    const viewport = board.locator(".viewport");
    const target = board.locator('[data-box="review"]');
    const distance = () =>
      frame.evaluate((el) => {
        const b = el.getBoundingClientRect(),
          v = el.closest(".viewport").getBoundingClientRect();
        return Math.max(
          Math.abs(b.x + b.width / 2 - v.x - v.width / 2),
          Math.abs(b.y + b.height / 2 - v.y - v.height / 2),
        );
      });
    await expect.poll(distance).toBeLessThan(2);
    const rect = await frame.boundingBox();
    const area = await viewport.boundingBox();
    expect(rect.width).toBeLessThanOrEqual(area.width - 47);
    expect(rect.height).toBeLessThanOrEqual(area.height - 47);
    await captureReviewScreenshot(page, info, "box-link");

    const layerButton = board.getByRole("button", { name: "라벨, 박스 및 리스트" });
    await layerButton.click();
    const panel = board.locator("#layers");
    await expect(panel.getByRole("button", { name: "라벨", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await panel.getByRole("button", { name: "박스", exact: true }).click();
    await expect(panel.locator(".box-row")).toHaveCount(3);
    await expect(panel.locator(".empty-box")).toContainText("비어 있음");
    const firstRow = panel.locator("button.box-row").first();
    await expect.poll(() => firstRow.evaluate(boxRowOffsets)).toEqual([0, 0, 0]);
    await captureReviewScreenshot(page, info, "box-list");
    await panel.getByRole("button", { name: /구현 및 검증/ }).click();
    await expect(panel).toBeHidden();
    const single = board.locator('[data-issue="i3"]');
    await expect.poll(async () => Math.round((await single.boundingBox()).width)).toBe(208);
    await expect.poll(distance).toBeGreaterThan(100);
    await layerButton.click();
    await panel.getByRole("button", { name: "박스", exact: true }).click();
    await panel.getByRole("button", { name: /앱 검수 대기/ }).click();
    await expect.poll(distance).toBeLessThan(2);

    await viewport.evaluate((el) => el.scrollBy(-35, 0));
    await expect.poll(distance).toBeGreaterThan(20);
    await target.press("Enter");
    await expect.poll(distance).toBeLessThan(2);

    await board.locator('[data-issue="i4"]').click();
    const membership = board.locator("button.membership");
    await expect(membership).toContainText("앱 검수 대기");
    await expect.poll(() => membership.evaluate(boxRowOffsets)).toEqual([0, 0]);
    await captureReviewScreenshot(page, info, "box-detail");
    await membership.click();
    await expect(board.getByRole("dialog")).toBeHidden();
    await expect.poll(distance).toBeLessThan(2);

    await board.locator('[popovertarget="zoom"]').click();
    await board.getByRole("button", { name: "전체 맞춤" }).click();
    await expect.poll(distance).toBeGreaterThan(20);
    await page.keyboard.press("Escape");
    await captureReviewScreenshot(page, info, "box-fit");
  },
);

test(
  "a delayed empty box link scrolls only the Layers panel and reopens on Labels",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    const board = await visit(page, null, "?box=last");
    await expect(board.getByText("이 박스를 찾을 수 없습니다.")).toHaveCount(0);
    const many = Array.from({ length: 40 }, (_, n) => ({
      ...boxes[0],
      boxId: String(n),
      name: `묶음 ${n}`,
    }));
    await publish(page, {
      ...graph,
      issues: [],
      edges: [],
      boxes: [...many, { ...boxes[2], boxId: "last" }],
    });
    const panel = board.locator("#layers");
    await expect(panel.locator(".empty-box").last()).toBeInViewport();
    expect(await panel.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(panel.locator("button.box-row")).toHaveCount(0);
    await expect(board.locator("caffold-issue-graph")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await board.getByRole("button", { name: "라벨, 박스 및 리스트" }).click();
    await expect(panel.locator(".badge")).toHaveCount(20);
    await page.keyboard.press("Escape");
    await publish(page, graph);
    await expect(board.locator(".card")).toHaveCount(9);
    await expect(board.getByText("이 박스를 찾을 수 없습니다.")).toHaveCount(0);
  },
);

test(
  "a missing box keeps the board usable until another selection",
  { tag: "@all-viewports" },
  async ({ page }, info) => {
    const board = await visit(page, graph, "?box=foreign");
    await expect(board.locator(".alerts [role=status]")).toHaveText("이 박스를 찾을 수 없습니다.");
    await captureReviewScreenshot(page, info, "missing-box");
    await board.locator('[data-issue="i4"]').click();
    await expect(board.locator(".alerts [role=status]")).toHaveCount(0);
    await expect(board.getByRole("dialog")).toBeVisible();
    await expect(board.locator(".membership")).toHaveCount(0);
  },
);

test(
  "a closed issue has no membership even if the old box has open members",
  { tag: "@server-changes" },
  async ({ page }) => {
    const data = { ...graph, boxes, edges: [], issues: [] };
    const board = await visit(page, data);
    await page.route("**/api/workspaces/*/issues/past0", (r) =>
      r.fulfill({
        json: {
          ...data,
          issues: [{ ...closed[0], labelIds: [], description: "", boxId: "review" }],
          neighbors: [],
        },
      }),
    );
    await board.locator('[popovertarget="closed"]').click();
    await board.locator(".closed").first().click();
    await expect(board.locator(".body h3")).toHaveText(closed[0].title);
    await expect(board.locator(".membership")).toHaveCount(0);
    await publish(page, { ...data, issues: [{ ...issues[4], boxId: "review" }] });
    await expect(board.locator(".card")).toBeVisible();
    await expect(board.locator(".membership")).toHaveCount(0);
    await publish(page, { ...data, boxes: [] });
    await expect(board.locator(".membership")).toHaveCount(0);
  },
);

test(
  "long box names wrap in Layers and details while tabs keep a single line",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    if (info.project.name === "phone") await page.setViewportSize({ width: 320, height: 640 });
    const name =
      "앱 검수 대기 · 모바일과 데스크톱에서 사용자가 직접 확인할 변경사항 " + "검수".repeat(20);
    const data = {
      ...graph,
      issues: [{ ...issues[4], boxId: "review" }],
      edges: [],
      boxes: [{ ...boxes[1], name }, { ...boxes[2], name: "متابعة " + "المراجعة".repeat(7) }],
    };
    const board = await visit(page, data, "?box=review");
    const tab = board.getByRole("button", { name, exact: true });
    await expect(tab).toBeVisible();
    expect(await tab.locator("bdi").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await captureReviewScreenshot(page, info, "box-long-tab");

    await page.locator("html").evaluate((el) => {
      el.dataset.theme = "dark";
      el.style.setProperty("--interface-scale", "1.25");
    });
    await board.locator('[data-issue="i4"]').click();
    const membership = board.locator("button.membership");
    await expect(membership).toHaveText(name);
    expect(await membership.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect.poll(() => membership.evaluate(boxRowOffsets)).toEqual([0, 0]);
    await captureReviewScreenshot(page, info, "box-long-dark");

    await page.keyboard.press("Escape");
    await expect(board.getByRole("dialog")).toBeHidden();
    await setPageDisplayLocale(page, "ar");
    await board.locator('[popovertarget="layers"]').click();
    const panel = board.locator("#layers");
    await panel.getByRole("button", { name: "المربعات", exact: true }).click();
    const open = panel.locator("button.box-row");
    const empty = panel.locator(".empty-box");
    await expect(open.locator("bdi")).toHaveText(name);
    await expect.poll(() => open.evaluate(boxRowOffsets)).toEqual([0, 0, 0]);
    await expect.poll(() => empty.evaluate(boxRowOffsets)).toEqual([0, 0]);
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await captureReviewScreenshot(page, info, "box-long-rtl");
  },
);

test(
  "overlapping boxes keep their own members and a repeated Markdown link fits the moved frame",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }, info) => {
    const data = {
      ...graph,
      boxes,
      edges: [],
      issues: [
        { ...issues[0], boxId: "build" },
        { ...issues[8], boxId: "build" },
        { ...issues[4], boxId: "review" },
        issues[3],
      ],
    };
    const board = await visit(page, data, "?box=review");
    const frame = board.locator(".world .frame").last();
    const distance = () =>
      frame.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const v = el.closest(".viewport").getBoundingClientRect();
        return Math.abs(b.x + b.width / 2 - v.x - v.width / 2);
      });
    await expect.poll(distance).toBeLessThan(2);
    await captureReviewScreenshot(page, info, "box-overlap");

    await board.locator('[data-issue="i3"]').click();
    await expect(board.getByRole("dialog")).toBeVisible();
    await expect(board.locator(".membership")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(board.getByRole("dialog")).toBeHidden();

    await page.route("**/api/workspaces/*/issues/i4", (r) =>
      r.fulfill({
        json: {
          ...data,
          issues: [{ ...data.issues[2], description: `[이 박스 다시 보기](${url}?box=review)` }],
          neighbors: [],
        },
      }),
    );
    const card = board.locator('[data-issue="i4"]');
    await card.click();
    await expect(board.locator("button.membership")).toHaveText("앱 검수 대기");
    await publish(page, {
      ...data,
      issues: data.issues.map((i) => (i.issueId === "i4" ? { ...i, column: 1 } : i)),
    });
    await expect.poll(distance).toBeGreaterThan(240);
    await board.getByRole("link", { name: "이 박스 다시 보기" }).click();
    await expect(board.getByRole("dialog")).toBeHidden();
    await expect.poll(distance).toBeLessThan(2);
    await expect(page).toHaveURL(url + "?box=review");
  },
);

test(
  "a title drag cancels selection while keyboard and Action Hints can find the box",
  { tag: ["@desktop", "@webkit"] },
  async ({ page }) => {
    const board = await visit(
      page,
      { ...graph, boxes, edges: [], issues: [{ ...issues[4], boxId: "review" }] },
      "?box=review",
    );
    const tab = board.locator('[data-box="review"]');
    await expect(tab).toBeVisible();

    const viewport = board.locator(".viewport");
    const left = async () => Math.round((await tab.boundingBox()).x);
    const start = await left();
    await viewport.evaluate((el) => el.scrollBy(-45, 0));
    await expect.poll(left).toBe(start + 45);
    const p = await tab.boundingBox();
    await page.mouse.move(p.x + 10, p.y + 10);
    await page.mouse.down();
    await page.mouse.move(p.x + 35, p.y + 10);
    await page.mouse.up();
    await expect.poll(left).toBe(start + 45);

    await activateActionHint(page, "앱 검수 대기");
    await expect.poll(left).toBe(start);
    await viewport.evaluate((el) => el.scrollBy(-45, 0));
    await expect.poll(left).toBe(start + 45);
    await tab.press("Space");
    await expect.poll(left).toBe(start);

    const trigger = board.locator('[popovertarget="layers"]');
    await trigger.press("Enter");
    const panel = board.locator("#layers");
    await panel.getByRole("button", { name: "박스", exact: true }).press("Space");
    await expect(panel.locator(".empty-box")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
  },
);

test(
  "a box link waits for a successful snapshot and ignores the retired channel",
  { tag: "@server-steady" },
  async ({ page }) => {
    const board = await visit(page, null, "?box=review");
    await page.evaluate(() => {
      window.__failedBoard = window.__botBoardSource;
      window.__failedBoard.emitChannelError();
    });
    await board.getByRole("button", { name: "다시 시도" }).click();
    await page.waitForFunction(
      () =>
        window.__botBoardSource !== window.__failedBoard &&
        window.__botBoardSource?.readyState === 1,
    );
    await page.evaluate((data) => window.__failedBoard.emit("workspace-board-snapshot", data), graph);
    await expect(board.locator(".notice")).toHaveCount(0);
    await publish(page, { ...graph, boxes, issues: [], edges: [] });
    await expect(board.locator("#layers")).toBeVisible();
    await expect(board.locator(".empty-box")).toHaveCount(3);
    await expect(board.locator(".notice")).toHaveCount(0);
  },
);

test(
  "Tab reveals a title covered by the minimap even when the box spans multiple screens",
  { tag: ["@desktop", "@webkit"] },
  async ({ page, browserName }) => {
    const board = await visit(page, {
      ...graph,
      boxes,
      issues: [
        { ...issues[0], boxId: "build" },
        { ...issues[8], boxId: "build", row: 12, column: 6 },
      ],
      edges: [],
    });
    const title = board.locator('[data-box="build"]');
    const map = board.locator("caffold-board-minimap");
    await expect(title).toBeVisible();

    await board.locator('[data-issue="i0"]').focus();
    const r = await title.boundingBox();
    const cover = await map.boundingBox();
    await board
      .locator(".viewport")
      .evaluate((el, [x, y]) => el.scrollBy(x, y), [r.x - cover.x - 6, r.y - cover.y - 6]);
    const top = async () => (await title.boundingBox()).y;
    await expect.poll(top).toBeLessThan(cover.y + 10);

    const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    await page.keyboard.press(`Shift+${tab}`);
    await expect(title).toBeFocused();
    await expect.poll(top).toBeGreaterThan(cover.y + cover.height);
    await expect(title).toBeInViewport();
  },
);

test("a touch scroll from a box title is not a tap", { tag: "@phone" }, async ({ page }) => {
  const board = await visit(
    page,
    { ...graph, boxes, edges: [], issues: [{ ...issues[4], boxId: "review" }] },
    "?box=review",
  );
  const title = board.locator('[data-box="review"]');
  await expect(title).toBeVisible();
  const viewport = board.locator(".viewport");
  const left = async () => Math.round((await title.boundingBox()).x);
  const center = await left();
  await viewport.evaluate((el) => el.scrollBy(-40, 0));
  await expect.poll(left).toBe(center + 40);
  await title.tap();
  await expect.poll(left).toBe(center);

  const r = await title.boundingBox();
  const client = await page.context().newCDPSession(page);
  const point = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await client.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ ...point, x: point.x - 60 }],
  });
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(left).toBeLessThan(center - 10);
  await client.detach();
});

test(
  "an empty snapshot and a detached scroll keep the reader's view after a box link",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    const data = {
      ...graph,
      boxes,
      edges: [],
      issues: [
        { ...issues[3], boxId: "review" },
        { ...issues[5], boxId: "review", column: 5 },
      ],
    };
    const board = await visit(page, data, "?box=review");
    const card = board.locator('[data-issue="i3"]');
    const viewport = board.locator(".viewport");
    const saved = () =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key)), `caffold:bot-board:${workspaceId}`);
    await expect.poll(async () => (await saved())?.zoom).toBeLessThan(1);
    const initial = await saved();
    // The linked card must already be inside its frame on first presentation.
    const outline = board.locator(".world .frame");
    const inset = (await card.boundingBox()).x - (await outline.boundingBox()).x;
    expect(inset).toBeCloseTo(12 * initial.zoom, 1);

    await viewport.evaluate((el) => el.scrollBy(51, 0));
    await expect.poll(async () => (await saved()).x).toBeGreaterThan(initial.x + 45);
    const current = await saved();
    const position = await card.boundingBox();

    const previous = await viewport.elementHandle();
    await publish(page, { ...data, issues: [] });
    await expect(viewport).toHaveCount(0);
    await previous.evaluate((el) => el.dispatchEvent(new Event("scroll")));
    expect(await saved()).toEqual(current);
    await publish(page, data);
    await expect(card).toBeVisible();
    await expect.poll(() => card.boundingBox()).toEqual(position);
    expect(await saved()).toEqual(current);
  },
);

const reviewList = {
  listId: "review",
  name: "앱 검수 대기",
  color: "blue",
  position: 0,
  row: 0,
  column: 0,
  rowSpan: 2,
  joinLeft: false,
  path: `${url}?list=review`,
};

const queue = issues.map((issue, listPosition) => ({
  ...issue,
  row: null,
  column: null,
  listId: "review",
  listPosition,
}));

const listBoard = { ...graph, lists: [reviewList], issues: queue };

test(
  "a list row and the full list show the assigned bot before the linked Task",
  { tag: "@server-steady" },
  async ({ page }) => {
    const data = assign(listBoard, { i0: { botId: reviewer.botId }, i1: { botId, taskId: null } });
    const board = await visit(page, data, "?list=review");
    await publishBots(page, [lead, reviewer]);

    const frame = board.locator('[data-list="review"]');
    const names = (surface, id) =>
      surface.locator(`.list-item-button[data-issue="${id}"] .connection bdi`);
    await expect(names(frame, "i0")).toHaveText([reviewer.title, taskNames[0]]);
    await expect(names(frame, "i1")).toHaveText([task.title]);

    await frame.locator(".footer").click();
    const full = board.locator(".list-reader");
    await expect(names(full, "i0")).toHaveText([reviewer.title, taskNames[0]]);
    await expect(names(full, "i1")).toHaveText([task.title]);
    await expect(names(full, "i2")).toHaveText([taskNames[2]]);
  },
);

test(
  "two empty lists keep the map, zoom and a destination in Layers",
  { tag: ["@desktop", "@webkit"] },
  async ({ page }, info) => {
    const empty = {
      ...listBoard,
      issues: [],
      edges: [],
      lists: [
        reviewList,
        { ...reviewList, listId: "later", name: "다음 배포", column: 2, position: 1 },
      ],
    };

    const board = await visit(page, empty, "?list=review");
    const frame = board.locator('[data-list="review"]');
    await expect(frame.locator(".no-members")).toHaveText("이슈가 없습니다.");
    await expect(frame.locator(".footer")).toBeDisabled();
    await expect(board.locator("caffold-board-minimap .list")).toHaveCount(2);
    await expect(board.locator('[popovertarget="zoom"]')).toBeEnabled();
    await captureReviewScreenshot(page, info, "lists-empty");

    await board.locator('[popovertarget="layers"]').click();
    await board.getByText("리스트", { exact: true }).click();
    await board.locator("button.box-row").filter({ hasText: "다음 배포" }).click();
    await expect(board.locator('[data-list="later"]')).toBeInViewport();

    await publish(page, listBoard);
    await expect(board.locator(".list-item-button")).toHaveCount(9);
    await expect(board.locator(".wire")).toHaveCount(0);

    await publish(page, {
      ...listBoard,
      issues: [
        { ...issues[0], column: -1, row: 0 },
        { ...issues[1], column: 2, row: 0 },
        ...queue.slice(2),
      ],
    });
    await expect(board.locator(".card")).toHaveCount(2);
    await expect(board.locator(".wire")).toHaveCount(1);
    await expect(board.locator(".error")).toHaveCount(0);
    await expect
      .poll(() =>
        frame.evaluate((el) => {
          const wire = el.getRootNode().querySelector(".wire");
          const bounds = el.getBoundingClientRect();
          const matrix = wire.getScreenCTM();
          const length = wire.getTotalLength();
          for (let at = 0; at < length; at += 2) {
            const p = wire.getPointAtLength(at).matrixTransform(matrix);
            if (p.x > bounds.left && p.x < bounds.right && p.y > bounds.top && p.y < bounds.bottom)
              return true;
          }
          return false;
        }),
      )
      .toBe(false);

    await board.locator('[popovertarget="zoom"]').click();
    await board.getByRole("button", { name: "전체 맞춤" }).click();
    await page.keyboard.press("Escape");
    await expect(frame).toBeInViewport({ ratio: 0.98 });
    await captureReviewScreenshot(page, info, "lists-route");
  },
);

test(
  "the layer tabs stay put as labels, boxes and lists scroll under them, clear of Tab and hints",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page, browserName }) => {
    const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    const lists = Array.from({ length: 20 }, (_, n) => ({
      ...reviewList,
      listId: `list-${n}`,
      name: `리스트 ${n}`,
      column: n * 2,
      position: n,
    }));
    const board = await visit(page, { ...listBoard, issues: [], edges: [], lists });
    const opener = board.locator('[popovertarget="layers"]');
    const layers = board.locator("#layers");
    const tabs = layers.locator(".layer-tabs");
    const rows = layers.locator("button.box-row");
    await opener.press("Enter");
    await expect(layers.locator(".badge")).toHaveCount(20);
    const rest = await pinnedBand(tabs);
    expect(rest.covers).toBe(true);
    const scrolled = await layers.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop;
    });
    expect(scrolled).toBeGreaterThan(0);
    expect(await pinnedBand(tabs)).toEqual(rest);

    await tabs.getByRole("button", { name: "박스", exact: true }).click();
    await expect(layers.getByText("아직 박스가 없습니다.")).toBeVisible();
    expect(await pinnedBand(tabs)).toEqual(rest);
    await tabs.getByRole("button", { name: "리스트", exact: true }).click();
    await expect(rows).toHaveCount(20);
    await layers.evaluate((el) => (el.scrollTop = el.scrollHeight));
    expect(await pinnedBand(tabs)).toEqual(rest);

    // Tab back to a row the tabs partly cover brings it out below.
    await layers.evaluate((el) => {
      const bottom = el.querySelector(".layer-tabs").getBoundingClientRect().bottom;
      const row = el.querySelectorAll("button.box-row")[5].getBoundingClientRect();
      el.scrollTop += row.top - bottom + 10;
    });
    await rows.nth(6).focus();
    await page.keyboard.press(`Shift+${tab}`);
    await expect(rows.nth(5)).toBeFocused();
    const band = await tabs.boundingBox();
    expect((await rows.nth(5).boundingBox()).y).toBeGreaterThan(band.y + band.height);

    // A row with its middle behind the tabs takes no hint.
    await layers.evaluate((el) => {
      const bottom = el.querySelector(".layer-tabs").getBoundingClientRect().bottom;
      const row = el.querySelectorAll("button.box-row")[4].getBoundingClientRect();
      el.scrollTop += row.top - bottom + row.height * 0.75;
    });
    await page.keyboard.press("f");
    const hints = popoverActionHintDialog(page);
    await expect(hints.getByRole("button", { name: / — 리스트 5$/ })).toBeVisible();
    await expect(hints.getByRole("button", { name: / — 리스트 4$/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(hints).toBeHidden();
    await expect(layers).toBeHidden();
    await expect(opener).toBeFocused();
  },
);

test(
  "list footer opens every issue, and dismissal returns to the selected row",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    // Five labels fit on one line with the narrower fallback glyphs on Linux.
    const expectedLabels = [
      names[0], names[1], names[5], names[10], names[12], names[14], names[18],
    ];
    const data = {
      ...listBoard,
      issues: queue.map((row, i) =>
        i === 1
          ? {
              ...row,
              labelIds: ["18", "14", "12", "10", "5", "1", "0"],
              title: row.title.repeat(2),
            }
          : row,
      ),
    };

    const board = await visit(page, data, "?list=review");
    const frame = board.locator('[data-list="review"]');
    const footer = frame.locator(".footer");
    await expect(footer).toHaveAccessibleName("앱 검수 대기 · 전체 9개 보기");

    const sizes = await frame.evaluate((el) => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      return {
        clip: el.querySelector(".items").clientHeight,
        footer: el.querySelector(".footer").offsetHeight,
        rem,
      };
    });
    expect(sizes.clip + sizes.footer).toBe(278);
    expect(sizes.footer).toBeCloseTo(sizes.rem * 2.75, 0);
    await expect(frame.locator(".list-body")).toHaveJSProperty("offsetWidth", 208);
    expect(await frame.evaluate((el) => el.offsetWidth)).toBe(Math.round(208 + sizes.rem * 1.5));
    await expect(frame.locator(".list-item-button").first()).toBeEnabled();
    await expect(frame.locator(".list-item-button").nth(2)).toBeDisabled();

    const preview = frame.locator(".list-item-button").nth(1).locator(".tags");
    await expect(preview.locator(".badge")).toHaveText(expectedLabels);
    await expect(preview).not.toContainText("+5");

    const mapLabels = board.locator("caffold-board-minimap .list .pill");
    await expect(mapLabels.nth(5)).toBeAttached();
    expect(await mapLabels.nth(5).getAttribute("y")).not.toBe(await mapLabels.nth(1).getAttribute("y"));
    await captureReviewScreenshot(page, info, "lists-board");

    const history = await page.evaluate(() => window.history.length);
    await footer.click();
    const dialog = board.locator("caffold-content-dialog");
    const list = board.locator(".list-reader");
    const body = list.locator(".body");
    const rows = list.locator(".list-item-button");
    await expect(rows).toHaveCount(9);
    await expect(body).toHaveJSProperty("scrollTop", 0);
    const width = page.viewportSize().width;
    await expect(list.getByRole("dialog", { name: "앱 검수 대기", exact: true })).toHaveJSProperty(
      "offsetWidth", width <= 620 ? width : Math.min(36 * sizes.rem, width - 2 * sizes.rem),
    );

    const tags = rows.nth(1).locator(".tags");
    await expect(tags.locator(".badge")).toHaveText(expectedLabels);
    await expect(tags).not.toContainText("+5");
    expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (page.viewportSize().width <= 390) {
      // Measure within the row while the phone sheet slides into view.
      const { firstBottom, lastTop } = await tags.locator(".badge").evaluateAll((badges) => ({
        firstBottom: badges[0].offsetTop + badges[0].offsetHeight,
        lastTop: badges.at(-1).offsetTop,
      }));
      expect(lastTop).toBeGreaterThanOrEqual(firstBottom);
    }
    await captureReviewScreenshot(page, info, "lists-all");

    await rows.last().scrollIntoViewIfNeeded();
    const scroll = await body.evaluate((el) => el.scrollTop);
    await rows.last().click();
    await expect(dialog.locator("h3")).toHaveText(titles[8]);
    await expect(dialog.locator(".membership")).toHaveText("앱 검수 대기");
    await expect(board.getByRole("dialog", { name: "이슈", exact: true })).toHaveJSProperty(
      "offsetWidth", width <= 620 ? width : Math.min(56 * sizes.rem, width - 2 * sizes.rem),
    );
    await captureReviewScreenshot(page, info, "lists-detail");

    await page.keyboard.press("Escape");
    await expect(rows.last()).toBeFocused();
    await expect(body).toHaveJSProperty("scrollTop", scroll);

    await rows.last().click();
    const detailDialog = board.getByRole("dialog", { name: "이슈", exact: true });
    await detailDialog.getByRole("button", { name: "닫기", exact: true }).click();
    await expect(rows.last()).toBeFocused();
    await expect(body).toHaveJSProperty("scrollTop", scroll);
    expect(await page.evaluate(() => window.history.length)).toBe(history);

    await page.keyboard.press("Escape");
    await expect(footer).toBeFocused();

    await publish(page, { ...listBoard, issues: queue.slice(0, 2) });
    await expect(footer).toHaveText("전체 2개 보기");
    await expect(frame.locator(".list-item-button:enabled")).toHaveCount(2);
    await frame.locator(".list-item-button").last().click();
    await expect(dialog.locator("h3")).toHaveText(titles[1]);
    await expect(board.locator(".list-reader")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(frame.locator(".list-item-button").last()).toBeFocused();
  },
);

test("the issue and its linked schedule own hints above the full board list", {
  tag: ["@server-steady", "@webkit"]
}, async ({ page }) => {
  const board = await visit(page, listBoard, "?list=review");
  await board.locator('[data-list="review"] .footer').click();
  const row = board.locator(".list-reader .list-item-button").last();
  await row.click();

  const detail = board.locator("caffold-issue-dialog caffold-content-dialog:not(.list-reader)");
  const body = detail.locator(".body");
  await expect(body.getByRole("button", { name: /배포 후 상태 확인/ })).toBeVisible();
  await waitForDialogMotion(detail.getByRole("dialog", { name: "이슈", exact: true }));

  await page.keyboard.press("f");
  const hints = actionHintDialog(page);
  const scheduleHint = hints.getByRole("button", { name: / — 배포 후 상태 확인$/ });
  await expect(scheduleHint).toBeVisible();
  await expect(hints.getByLabel(titles[0])).toHaveCount(0);
  await page.keyboard.type((await scheduleHint.getAttribute("data-action-hint-code")).toLowerCase());

  await expect(body.getByRole("button", { name: "이전 버전" })).toBeVisible();
  await expect(body).toBeFocused();
  await waitForDialogMotion(body);

  await page.keyboard.press("f");
  const prior = hints.getByRole("button", { name: / — 이전 버전$/ });
  await expect(prior).toBeVisible();
  await page.keyboard.type((await prior.getAttribute("data-action-hint-code")).toLowerCase());
  await expect(body).toContainText("이전 배포 요건");

  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();

  await page.keyboard.press("f");
  await expect(hints.getByLabel(titles[8])).toBeVisible();
  await expect(prior).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("scroll mode moves the issue above a full list and returns to the same row", {
  tag: ["@server-steady", "@webkit"]
}, async ({ page }) => {
  const board = await visit(page, listBoard, "?list=review");
  await page.route("**/api/workspaces/*/issues/i8", (route) =>
    route.fulfill({
      json: {
        ...listBoard,
        neighbors: queue.slice(0, 8),
        issues: [{ ...queue[8], description: "검토할 변경 사항\n\n".repeat(60) }],
      },
    }),
  );

  await board.locator('[data-list="review"] .footer').click();
  const list = board.locator(".list-reader .body");
  const row = list.locator(".list-item-button").last();
  await row.click();
  const initial = await list.evaluate((el) => el.scrollTop);

  const detail = board.locator("caffold-issue-dialog caffold-content-dialog:not(.list-reader)");
  const body = detail.locator(".body");
  await expect(body.locator("caffold-markdown-preview")).toContainText("검토할 변경 사항");
  await waitForDialogMotion(detail.getByRole("dialog", { name: "이슈", exact: true }));

  await page.keyboard.press("?");
  const help = page.locator("caffold-keyboard-shortcut-dialog > dialog:modal");
  await expect(help).toBeVisible();
  await page.keyboard.press("?");
  await expect(help).toBeHidden();

  await page.keyboard.press("s");
  await page.keyboard.press("j");
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(list).toHaveJSProperty("scrollTop", initial);

  await page.keyboard.press("Escape");
  await expect(body).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await expect(list).toHaveJSProperty("scrollTop", initial);
});

test(
  "closing the full list before a row's detail answers opens nothing and returns to the footer",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    const board = await visit(page, listBoard, "?list=review");
    const footer = board.locator('[data-list="review"] .footer');
    const rows = board.locator(".list-reader .list-item-button");
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    await page.route("**/api/workspaces/*/issues/i8", async (route) => {
      started.resolve(route.request());
      await response.promise;
      await route.fallback().catch(() => {});
    });

    await footer.click();
    await rows.last().click();
    const held = await started.promise;
    await expect(board.getByRole("dialog")).toHaveCount(1);

    const abandoned = page.waitForEvent("requestfailed", (request) => request === held);
    await page.keyboard.press("Escape");
    await abandoned;
    response.resolve();
    await expect(board.getByRole("dialog")).toHaveCount(0);
    await expect(footer).toBeFocused();

    await footer.click();
    await rows.last().click();
    await expect(board.getByRole("dialog", { name: "이슈", exact: true })).toBeVisible();
    await expect(board.locator("caffold-content-dialog:not(.list-reader) h3")).toHaveText(titles[8]);
  },
);

test(
  "a full-list row whose issue is gone shows the notice and keeps the list's place",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    const board = await visit(page, listBoard, "?list=review");
    const rows = board.locator(".list-reader .list-item-button");
    await page.route("**/api/workspaces/*/issues/i8", (route) =>
      route.fulfill({ status: 404, json: { error: { code: "issue_not_found" } } }),
    );

    await board.locator('[data-list="review"] .footer').click();
    await rows.last().click();
    await expect(board.getByText("이 이슈를 찾을 수 없습니다.")).toBeVisible();
    await expect(board.getByRole("dialog")).toHaveCount(1);
    await expect(rows.last()).toBeFocused();

    await publish(page, { ...listBoard, issues: queue.slice(0, 8) });
    await expect(rows).toHaveCount(8);
    await expect(rows.last()).toBeFocused();
  },
);

test(
  "a clipped list link opens detail directly and locating it does not reopen it",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page }, info) => {
    const board = await visit(page, listBoard, "?list=missing&issue=i3&box=unknown");
    const dialog = board.locator("caffold-content-dialog");
    await expect(board.locator(".list-item-button:disabled").first()).toBeAttached();
    await expect(dialog.locator("h3")).toHaveText(titles[3]);
    await expect(board.locator(".list-reader")).toHaveCount(0);
    await captureReviewScreenshot(page, info, "lists-direct");

    await dialog.locator(".locate").click();
    await expect(board.getByRole("dialog")).toHaveCount(0);
    await expect(board.locator('[data-list="review"]')).toBeInViewport();

    await board.locator(".footer").click();
    await dialog.locator(".list-item-button").last().click();
    await expect(dialog.locator("h3")).toHaveText(titles[8]);

    await publish(page, graph);
    await expect(dialog.locator(".membership")).toHaveCount(0);
    await expect(dialog.locator("h3")).toHaveText(titles[8]);
    await page.keyboard.press("Escape");
    await expect(board.getByRole("dialog")).toHaveCount(0);
  },
);

test(
  "list clipping excludes partial rows from Tab and hints, while a drag pans the board",
  { tag: ["@desktop", "@webkit"] },
  async ({ page, browserName }, info) => {
    const board = await visit(page, listBoard, "?list=review");
    const frame = board.locator(".list-frame");
    const footer = frame.locator(".footer");
    const rows = frame.locator(".list-item-button");
    await expect(rows.nth(2)).toBeDisabled();
    await rows.nth(1).focus();
    await page.keyboard.press(
      browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab",
    );
    await expect(footer).toBeFocused();

    const hints = await enterActionHints(page);
    await expect(hints.getByLabel(titles[1])).toBeVisible();
    await expect(hints.getByLabel(titles[2])).toHaveCount(0);
    await expect(hints.getByLabel("전체 9개 보기")).toBeVisible();
    await captureReviewScreenshot(page, info, "lists-hints");
    await page.keyboard.press("Escape");

    const pos = await rows.first().boundingBox();
    await page.mouse.move(pos.x + 150, pos.y + 26);
    await page.mouse.down();
    await page.mouse.move(pos.x + 104, pos.y + 26, { steps: 4 });
    await page.mouse.up();
    await expect
      .poll(async () => Math.round((await rows.first().boundingBox()).x - pos.x))
      .toBe(-46);
    await expect(board.getByRole("dialog")).toHaveCount(0);

    await rows.first().click();
    await expect(board.locator(".body h3")).toHaveText(titles[0]);
    await publish(page, { ...listBoard, issues: queue.slice(1) });
    await expect(rows.first()).toHaveAttribute("data-issue", "i1");
    await page.keyboard.press("Escape");
    await expect(rows.first()).toBeFocused();

    await footer.click();
    await publish(page, { ...listBoard, issues: [], edges: [] });
    await expect(board.locator(".body .no-members")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(frame.locator(".tab")).toBeFocused();

    await publish(page, { ...listBoard, lists: [], issues: [], edges: [] });
    await expect(board.locator(".empty")).toBeVisible();
  },
);

test(
  "a swipe over a clipped row pans the canvas and a footer tap opens the sheet",
  { tag: "@phone" },
  async ({ page }, info) => {
    const board = await visit(page, listBoard, "?list=review");
    const frame = board.locator(".list-frame");
    const row = frame.locator(".list-item-button").nth(2);
    await expect(row).toBeDisabled();
    const r = await row.boundingBox();
    const client = await page.context().newCDPSession(page);
    const point = { x: r.x + r.width / 2, y: r.y + 6 };
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await client.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ ...point, x: point.x - 60 }],
    });
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(async () => (await row.boundingBox()).x).toBeLessThan(r.x - 10);

    const footer = await frame.locator(".footer").boundingBox();
    const start = { x: footer.x + footer.width / 2, y: footer.y + footer.height / 2 };
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
    await client.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ ...start, x: start.x + 50 }],
    });
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(async () => (await row.boundingBox()).x).toBeGreaterThan(footer.x + 10);
    await client.detach();
    await expect(board.getByRole("dialog")).toHaveCount(0);

    await frame.locator(".footer").tap();
    await expect(board.locator(".body .list-item-button")).toHaveCount(9);

    await page.setViewportSize({ width: 320, height: 640 });
    await page.locator("html").evaluate((el) => {
      el.dataset.theme = "dark";
      el.dir = "rtl";
    });
    await captureReviewScreenshot(page, info, "lists-dark-rtl");
  },
);

test(
  "an issue link to a row inside the list centers that row even far from the origin",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page }) => {
    const board = await visit(
      page,
      { ...listBoard, lists: [{ ...reviewList, column: 15, row: -7 }] },
      "?issue=i1",
    );

    const row = board.locator('.list-frame [data-issue="i1"]');
    await expect(row).toBeInViewport();
    await expect
      .poll(async () => {
        const v = await board.locator(".viewport").boundingBox();
        const box = await row.boundingBox();
        return Math.abs(box.y + box.height / 2 - v.y - v.height / 2);
      })
      .toBeLessThan(2);
    await expect(board.getByRole("dialog")).toHaveCount(0);
  },
);

test(
  "a missing list waits for the board and takes precedence over a box",
  { tag: "@server-steady" },
  async ({ page }) => {
    const board = await visit(page, null, "?box=unknown&list=gone");
    const missing = board.getByText("리스트를 찾을 수 없습니다.");
    await expect(missing).toHaveCount(0);

    await publish(page, listBoard);
    await expect(missing).toBeVisible();
    await expect(board.getByRole("dialog")).toHaveCount(0);
  },
);

test(
  "an issue lookup failure can be retried without mistaking it for a missing issue",
  { tag: "@server-changes" },
  async ({ page }) => {
    const board = await visit(page, null, "?issue=past0");
    await page.route(
      "**/api/workspaces/*/issues/past0",
      (r) => r.fulfill({ status: 503, json: { error: { code: "unavailable" } } }),
      { times: 1 },
    );

    await publish(page, listBoard);
    const retry = board.locator(".alerts .retry");
    await expect(retry).toHaveCount(1);

    await retry.click();
    await expect(board.locator(".body h3")).toHaveText(closed[0].title);
    await expect(retry).toHaveCount(0);
  },
);

test(
  "list order follows live snapshots without losing the reader's position",
  { tag: ["@phone", "@desktop", "@webkit"] },
  async ({ page }, info) => {
    const extra = queue.map((row, i) => ({ ...row, issueId: "extra" + i, listPosition: i + 9 }));
    const data = { ...listBoard, issues: [...queue, ...extra] };
    const board = await visit(page, data, "?list=review");
    const footer = board.locator(".footer");
    await expect(footer).toHaveText("전체 18개 보기");
    const picture = board.locator("caffold-board-minimap .list");
    await expect(picture).toHaveCount(1);
    const before = await picture.evaluate((el) => el.innerHTML);

    await footer.click();
    const body = board.locator(".list-reader .body");
    const last = body.locator(".list-item-button").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    const y = (await last.boundingBox()).y;
    expect(await picture.evaluate((el) => el.innerHTML)).toBe(before);
    await last.focus();

    await publish(page, {
      ...data,
      issues: [
        { ...queue[0], issueId: "inserted" },
        ...data.issues.map((r) => ({ ...r, listPosition: r.listPosition + 1 })),
      ],
    });
    await expect(body.locator(".list-item-button")).toHaveCount(19);
    await expect(last).toBeFocused();
    await expect.poll(async () => Math.abs((await last.boundingBox()).y - y)).toBeLessThan(2);
    await captureReviewScreenshot(page, info, "lists-scrolled");

    const selected = body.locator('[data-issue="i8"]');
    await selected.click();
    await expect(board.locator(".body h3")).toHaveText(titles[8]);
    await publish(page, { ...data, issues: data.issues.filter((i) => i.issueId !== "i8") });
    await expect(board.locator(".membership")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(body.locator(".list-item-button").nth(9)).toBeFocused();
  },
);

test(
  "list names and counts remain distinct across display locales",
  { tag: "@phone" },
  async ({ page }, info) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const name = "검수 · " + "앱 검수 대기 ".repeat(12);
    const board = await visit(
      page,
      { ...listBoard, lists: [{ ...reviewList, name }] },
      "?list=review",
    );

    const footer = board.locator(".footer");
    await footer.tap();
    const dialog = board.locator(".list-reader");
    const total = dialog.locator("p");

    for (const locale of [
      "en",
      "ko",
      "ja",
      "es",
      "zh-Hans",
      "zh-Hant",
      "pt",
      "fr",
      "de",
      "it",
      "ru",
      "ar",
    ]) {
      await setPageDisplayLocale(page, locale);
      await expect(total).toContainText("9");
      await expect(total).toBeInViewport({ ratio: 0.98 });
      const text = await footer.innerText();
      expect(text).toContain("9");
      await expect(footer).toHaveAttribute("aria-label", name + " · " + text);
      expect(await dialog.locator(".body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
        true,
      );
    }
    await captureReviewScreenshot(page, info, "lists-locales");

    await page.keyboard.press("Escape");
    await board.locator('[popovertarget="layers"]').tap();
    await board.locator("#layers").getByRole("button", { name: "القوائم", exact: true }).tap();
    await expect(board.locator("#layers .box-row")).toHaveCount(1);
    await captureReviewScreenshot(page, info, "lists-layers-rtl");
  },
);

test(
  "a box and list sharing a title position stay reachable without competing hints",
  { tag: ["@desktop", "@webkit"] },
  async ({ page }, info) => {
    const data = {
      ...listBoard,
      boxes: [boxes[0]],
      edges: [],
      issues: [
        { ...issues[0], row: 0, column: 2, boxId: "build" },
        { ...issues[1], row: 2, column: 0, boxId: "build" },
      ],
    };

    const board = await visit(page, data, "?list=review");
    const list = board.locator('[data-list="review"] .tab');
    const box = board.locator('[data-box="build"]');
    await expect(list).toBeInViewport();

    const hints = await enterActionHints(page);
    await expect(hints.getByLabel(reviewList.name)).toBeVisible();
    await expect(hints.getByLabel(boxes[0].name)).toHaveCount(0);
    await page.keyboard.press("Escape");

    await box.focus();
    await expect(box).toBeFocused();
    await expect
      .poll(() =>
        box.evaluate((el) => {
          const { x, y } = el.getBoundingClientRect();
          return el.contains(el.getRootNode().elementFromPoint(x + 14, y + 12));
        }),
      )
      .toBe(true);
    await captureReviewScreenshot(page, info, "lists-overlap");

    await list.focus();
    await expect(list).toBeFocused();

    // The box now starts inside the joined run, away from either list's left edge.
    await publish(page, {
      ...data,
      lists: [
        { ...reviewList, listId: "before", name: "기획", column: -1, position: -1 },
        { ...reviewList, joinLeft: true },
      ],
    });
    await expect(board.locator("[data-joined-left] .tab")).toBeFocused();
    const joinedHints = await enterActionHints(page);
    await expect(joinedHints.getByLabel(reviewList.name)).toBeVisible();
    await expect(joinedHints.getByLabel(boxes[0].name)).toHaveCount(0);
    await page.keyboard.press("Escape");

    await board.locator('[popovertarget="layers"]').click();
    await board.locator("#layers").getByRole("button", { name: "박스", exact: true }).click();
    await board.locator("button.box-row").filter({ hasText: boxes[0].name }).click();
    await expect(board.locator("#layers")).toBeHidden();
    await expect(board.locator('[data-issue="i1"]')).toBeInViewport();
  },
);

test(
  "a list covers a box title only at the reading start where the title sits",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }) => {
    const data = {
      ...listBoard,
      boxes: [boxes[0]],
      edges: [],
      lists: [{ ...reviewList, column: 2 }],
      issues: [
        { ...issues[0], row: 0, column: 0, boxId: "build" },
        { ...issues[1], row: 2, column: 2, boxId: "build" },
      ],
    };
    const board = await visit(page, data, "?box=build");
    const box = board.locator('[data-box="build"]');
    const frame = box.locator("..");
    await expect(box).toBeInViewport();

    // The list sits on the box's top-right corner, away from a left-to-right title.
    await expect(frame).not.toHaveAttribute("data-covered");
    const open = await enterActionHints(page);
    await expect(open.getByLabel(boxes[0].name)).toBeVisible();
    await expect(open.getByLabel(reviewList.name)).toBeVisible();
    await page.keyboard.press("Escape");

    await setPageDisplayLocale(page, "ar");
    await expect(frame).toHaveAttribute("data-covered");
    const covered = await enterActionHints(page);
    await expect(covered.getByLabel(reviewList.name)).toBeVisible();
    await expect(covered.getByLabel(boxes[0].name)).toHaveCount(0);
    await page.keyboard.press("Escape");

    await box.focus();
    await expect(box).toBeFocused();
    await expect
      .poll(() =>
        box.evaluate((el) => {
          const { right, top, height } = el.getBoundingClientRect();
          return el.contains(el.getRootNode().elementFromPoint(right - 14, top + height / 2));
        }),
      )
      .toBe(true);
  },
);

const titleBoxes = [
  { boxId: "i18n", name: "다국어 · 번역과 검수", color: "teal" },
  { boxId: "ci", name: "CI", color: "blue" },
  { boxId: "site", name: "구현 · 사이트와 CI, 그리고 배포 전에 확인할 항목 전부", color: "violet" },
  { boxId: "under", name: "리스트 아래 제목", color: "amber" },
].map((b, position) => ({ ...b, position, path: `${url}?box=${b.boxId}` }));

function titleCard(issueId, title, row, column, boxId = null) {
  const path = `${url}?issue=${issueId}`;
  return { issueId, title, row, column, boxId, labelIds: [], taskId: null, closedAt: null, path };
}

function titleEdge([sourceNodeId, targetNodeId]) {
  return { sourceNodeId, targetNodeId };
}

// Each wire that passes through a box title, as [wire index, box id].
function titleCrossings(viewport) {
  const root = viewport.getRootNode();
  const titles = Array.from(root.querySelectorAll(".frame:not(.list-frame) > .tab"), (tab) => [
    tab.dataset.box,
    tab.getBoundingClientRect(),
  ]);
  return Array.from(root.querySelectorAll(".wire")).flatMap((wire, index) => {
    const matrix = wire.getScreenCTM();
    const length = wire.getTotalLength();
    return titles.flatMap(([box, r]) => {
      for (let at = 0; at <= length; at++) {
        const p = wire.getPointAtLength(at).matrixTransform(matrix);
        if (p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom) return [[index, box]];
      }
      return [];
    });
  });
}

function straight(d) {
  return new Set(d.slice(1).split("L").map((point) => point.split(" ")[0])).size === 1;
}

test(
  "wires go around box titles, even close above a first card, and still cross box interiors",
  { tag: "@server-steady" },
  async ({ page }, info) => {
    const data = {
      ...graph,
      boxes: titleBoxes,
      lists: [{ ...reviewList, column: 4 }],
      issues: [
        titleCard("s0", "시연과 문서의 기준 버전 정하기", -1, 0),
        titleCard("s1", "릴리스 노트 정리", -1, 1),
        titleCard("s2", "새 웹사이트가 정식 태그에서 읽기", -1, 2),
        titleCard("s4", "지금은 docs에 영문 기록 보관", -1, 4),
        titleCard("a1", "웹사이트 12개 언어 · 본문과 예시 화면 번역", 0, 0, "i18n"),
        titleCard("a2", "웹사이트 언어 전환 · 읽던 문단과 테마 유지", 1, 0, "i18n"),
        titleCard("b1", "두 저장소의 미리보기와 배포 연결하기", 0, 1, "ci"),
        titleCard("c1", "웹사이트 탐색과 F·S 모드 · 시안 반영", 0, 2, "site"),
        titleCard("u1", "리스트 옆 카드", 0, 5, "under"),
        titleCard("u2", "리스트 아래 카드", 2, 4, "under"),
      ],
      edges: [
        ["s0", "a1"],
        ["s1", "b1"],
        ["s2", "c1"],
        ["a1", "a2"],
        ["s2", "a2"],
        ["s4", "u2"],
      ].map(titleEdge),
    };
    const board = await visit(page, data);
    const viewport = board.locator(".viewport");
    const wires = board.locator(".wire");
    await expect(wires).toHaveCount(6);
    await expect(board.locator('[data-box="under"]').locator("..")).toHaveAttribute("data-covered");
    await captureReviewScreenshot(page, info, "box-title-wires");
    await board.locator('[popovertarget="zoom"]').click();
    await board.getByRole("button", { name: "전체 맞춤" }).click();
    await page.keyboard.press("Escape");
    await captureReviewScreenshot(page, info, "box-title-wires-fit");

    await expect.poll(() => viewport.evaluate(titleCrossings)).toEqual([]);
    // A title that ends before the card's middle leaves its wire straight,
    // and a wire between members runs inside its box.
    expect(straight(await wires.nth(1).getAttribute("d"))).toBe(true);
    expect(straight(await wires.nth(3).getAttribute("d"))).toBe(true);
    // The list over the last title still keeps its wire outside.
    const throughList = await wires.nth(5).evaluate((wire) => {
      const r = wire.getRootNode().querySelector(".list-frame").getBoundingClientRect();
      const matrix = wire.getScreenCTM();
      for (let at = 0; at <= wire.getTotalLength(); at++) {
        const p = wire.getPointAtLength(at).matrixTransform(matrix);
        if (p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom) return true;
      }
      return false;
    });
    expect(throughList).toBe(false);
  },
);

test(
  "a box title's name, members, size and reading direction reroute only the wires it would cross",
  { tag: "@server-changes" },
  async ({ page }, info) => {
    const box = { ...titleBoxes[0], name: "Review QA" };
    const data = {
      ...graph,
      boxes: [box],
      // Leave a column open so only the title can deflect the vertical wires.
      issues: [
        titleCard("s0", "시연과 문서의 기준 버전 정하기", -1, 0),
        titleCard("s1", "릴리스 노트 정리", -1, 2),
        titleCard("m0", "웹사이트 12개 언어 · 본문과 예시 화면 번역", 0, 0, "i18n"),
        titleCard("m1", "두 저장소의 미리보기와 배포 연결하기", 0, 2, "i18n"),
      ],
      edges: [["s0", "m0"], ["s1", "m1"]].map(titleEdge),
    };
    const board = await visit(page, data);
    const viewport = board.locator(".viewport");
    const wires = board.locator(".wire");
    const shape = async () => [
      straight(await wires.first().getAttribute("d")),
      straight(await wires.last().getAttribute("d")),
    ];
    const scale = (value) =>
      page.locator("html").evaluate((el, v) => el.style.setProperty("--interface-scale", v), value);
    await expect(wires).toHaveCount(2);

    // The title ends before the first card's middle at the smallest interface
    // size and reaches past it at the largest.
    await scale("0.9");
    await expect.poll(shape).toEqual([true, true]);
    await scale("1.2");
    await expect.poll(shape).toEqual([false, true]);
    expect(await viewport.evaluate(titleCrossings)).toEqual([]);
    await scale("0.9");
    await expect.poll(shape).toEqual([true, true]);

    const name = "다국어 · 번역과 검수, 사이트 배포 준비";
    const renamed = { ...data, boxes: [{ ...box, name }] };
    await publish(page, renamed);
    await expect(board.locator('[data-box="i18n"]')).toHaveText(name);
    await expect.poll(shape).toEqual([false, true]);
    expect(await viewport.evaluate(titleCrossings)).toEqual([]);
    await captureReviewScreenshot(page, info, "box-title-renamed");

    // In a right-to-left interface the title starts over the other column.
    await setPageDisplayLocale(page, "ar");
    await expect.poll(shape).toEqual([true, false]);
    expect(await viewport.evaluate(titleCrossings)).toEqual([]);
    await captureReviewScreenshot(page, info, "box-title-rtl");
    await setPageDisplayLocale(page, "ko");
    await expect.poll(shape).toEqual([false, true]);

    // Leaving the box moves the title over the remaining member.
    await publish(page, {
      ...renamed,
      issues: renamed.issues.map((i) => (i.issueId === "m0" ? { ...i, boxId: null } : i)),
    });
    await expect.poll(shape).toEqual([true, false]);
    expect(await viewport.evaluate(titleCrossings)).toEqual([]);
    await captureReviewScreenshot(page, info, "box-title-membership");

    // Moving the remaining member to another column takes the title along.
    const before = await wires.last().getAttribute("d");
    await publish(page, {
      ...renamed,
      issues: renamed.issues.map((i) =>
        i.issueId === "m0" ? { ...i, boxId: null } : i.issueId === "m1" ? { ...i, column: 3 } : i,
      ),
    });
    await expect(wires.last()).not.toHaveAttribute("d", before);
    expect(await viewport.evaluate(titleCrossings)).toEqual([]);
    expect(straight(await wires.first().getAttribute("d"))).toBe(true);
  },
);

test(
  "a repeated list link in a member description follows the moved list and cancels return",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page }) => {
    const board = await visit(page, listBoard, "?list=review");
    await page.route("**/api/workspaces/*/issues/i0", (route) =>
      route.fulfill({
        json: {
          ...listBoard,
          issues: [{ ...queue[0], description: `[검수로 이동](${reviewList.path})` }],
          neighbors: [],
        },
      }),
    );

    await board.locator(".footer").click();
    await board.locator(".body .list-item-button").first().click();
    const link = board.getByRole("link", { name: "검수로 이동" });
    await expect(link).toBeVisible();

    const frame = board.locator(".list-frame");
    await publish(page, { ...listBoard, lists: [{ ...reviewList, column: 8 }] });
    await expect(frame).not.toBeInViewport();

    await link.click();
    await expect(board.getByRole("dialog")).toHaveCount(0);
    await expect(frame).toBeInViewport({ ratio: 0.98 });
    await expect(page).toHaveURL(reviewList.path);
  },
);

test(
  "three and eighteen issues keep the same outline and fixed footer",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page }, info) => {
    const review = queue.slice(0, 3);
    const later = {
      ...reviewList,
      listId: "later",
      position: 1,
      column: 1,
      name: "구현 중",
      color: "amber",
    };
    const backlog = Array.from({ length: 18 }, (_, i) => ({
      ...queue[i % queue.length],
      listId: "later",
      issueId: `later-${i}`,
      listPosition: i,
    }));

    const data = {
      ...listBoard,
      lists: [reviewList, later],
      issues: [...review, ...backlog],
      edges: [],
    };

    const board = await visit(page, data, "?list=review");
    const frames = board.locator(".list-frame");
    await expect(frames).toHaveCount(2);
    await expect(frames.first().locator(".footer")).toHaveText("전체 3개 보기");
    await expect(frames.last().locator(".footer")).toHaveText("전체 18개 보기");

    await board.locator('[popovertarget="zoom"]').click();
    await board.getByRole("button", { name: "전체 맞춤" }).click();
    await page.keyboard.press("Escape");
    await expect(frames.last()).toBeInViewport({ ratio: 0.98 });
    const rects = await frames.evaluateAll((elements) =>
      elements.map((frame) => [frame.offsetHeight, frame.querySelector(".footer").offsetTop]),
    );
    expect(rects[0]).toEqual(rects[1]);
    await captureReviewScreenshot(page, info, "lists-queues");

    await frames.last().locator(".footer").click();
    const rows = board.locator(".body .list-item-button");
    await expect(rows).toHaveCount(18);
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows.last()).toBeInViewport({ ratio: 0.98 });
    await captureReviewScreenshot(page, info, "lists-reader");
  },
);

test(
  "two readers follow a move and a reorder while only the card endpoints draw a wire",
  { tag: "@server-changes" },
  async ({ page, context }) => {
    const other = await context.newPage();
    const build = { ...issues[0], row: 0, column: -1 };
    const release = { ...issues[1], row: 0, column: 2 };
    const pair = {
      ...listBoard,
      boxes: [boxes[0]],
      issues: [build, release, { ...queue[2], listPosition: 0 }],
      edges: [edges[1]],
    };

    const left = await visit(page, pair);
    const right = await visit(other, pair);
    await expect(left.locator(".wire")).toHaveCount(1);
    await expect(right.locator(".wire")).toHaveCount(1);
    await left.locator(".footer").click();

    const moved = {
      ...pair,
      lists: [{ ...reviewList, rowSpan: 3 }],
      issues: [{ ...release, boxId: "build" }, queue[0], { ...queue[2], listPosition: 1 }],
      edges: [edges[1]],
    };
    await publish(page, moved);
    await publish(other, moved);
    await expect(left.locator(".body .list-item-button strong")).toHaveText([titles[0], titles[2]]);
    await expect(right.locator(".list-frame .list-item-button strong")).toHaveText([titles[0], titles[2]]);
    await expect(left.locator(".wire")).toHaveCount(0);
    await expect(right.locator(".wire")).toHaveCount(0);
    await expect(right.locator('[data-box="build"]')).toBeVisible();

    const ordered = {
      ...moved,
      issues: [moved.issues[0], { ...queue[2], listPosition: 0 }, { ...queue[0], listPosition: 1 }],
    };
    await publish(page, ordered);
    await publish(other, ordered);
    await expect(left.locator(".body .list-item-button strong")).toHaveText([titles[2], titles[0]]);
    await expect(right.locator(".list-frame .list-item-button strong")).toHaveText([titles[2], titles[0]]);

    await publish(page, pair);
    await publish(other, pair);
    await expect(left.locator(".wire")).toHaveCount(1);
    await expect(right.locator(".wire")).toHaveCount(1);
    await other.close();
  },
);

test(
  "multiple schedule rows, long task names and a label-free title do not grow the list",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page }) => {
    const data = {
      ...listBoard,
      tasks: [{ ...tasks[4], title: "모바일 앱 검수 ".repeat(18) }],
      issues: [{ ...queue[4], title: "مراجعة 모바일 ".repeat(18), labelIds: [], listPosition: 0 }],
      edges: [],
    };

    const board = await visit(page, data, "?list=review");
    const frame = board.locator(".list-frame");
    const row = frame.locator(".list-item-button");
    await expect(row.locator(".connection")).toHaveCount(1);
    const height = await frame.evaluate((el) => el.offsetHeight);

    await page.evaluate(
      (data) => window.__botScheduleListSource.emit("workspace-schedule-list-snapshot", data),
      {
        workspaceId,
        schedules: [
          { ...schedule, issueId: "i4" },
          { ...schedule, issueId: "i4", scheduleId: "next", name: "다음 테스트 ".repeat(18) },
        ],
      },
    );
    await expect(row.locator(".connection")).toHaveCount(3);
    const name = row.locator(".connection bdi").first();
    expect(await name.evaluate((el) =>
      el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis",
    )).toBe(true);
    await expect(row.locator(".tags")).toHaveCount(0);
    await expect(row.locator("caffold-conversation-status-chip")).toBeVisible();
    await expect(frame).toHaveJSProperty("offsetHeight", height);

    await frame.locator(".footer").click();
    await expect(board.locator(".body .connection")).toHaveCount(3);
    const full = board.locator(".list-reader .connection bdi").first();
    expect(await full.evaluate((el) =>
      el.scrollWidth > el.clientWidth && getComputedStyle(el).whiteSpace === "nowrap",
    )).toBe(true);

    const next = board.locator(".list-reader .schedule bdi").last();
    expect(await next.evaluate((el) =>
      el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis",
    )).toBe(true);
    await expect(board.locator(".list-reader .tags")).toHaveCount(0);
    expect(await board.locator(".list-reader .body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  },
);

test(
  "platform light dismiss returns only the top dialog to the row and then the footer",
  { tag: "@phone" },
  async ({ page }) => {
    const board = await visit(page, listBoard, "?list=review");
    const footer = board.locator(".footer");
    await footer.tap();
    const list = board.locator(".list-reader");
    const row = list.locator(".list-item-button").last();
    await row.scrollIntoViewIfNeeded();
    const body = list.locator(".body");
    const scroll = await body.evaluate((el) => el.scrollTop);

    await row.tap();
    await expect(board.getByRole("heading", { name: titles[8], exact: true })).toBeVisible();
    await page.touchscreen.tap(4, 3);
    await expect(row).toBeFocused();
    await expect(body).toHaveJSProperty("scrollTop", scroll);

    await page.touchscreen.tap(4, 3);
    await expect(footer).toBeFocused();
    await expect(board.getByRole("dialog")).toHaveCount(0);
  },
);

test(
  "joining adjacent lists shares space while preserving each panel and its footer",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const next = {
      ...reviewList,
      listId: "next",
      name: "배포",
      column: 1,
      position: 1,
      color: "green",
      path: `${url}?list=next`,
    };
    const data = {
      ...listBoard,
      lists: [reviewList, next],
      issues: [queue[0], { ...queue[1], listId: "next", listPosition: 0 }],
    };
    const board = await visit(page, data, "?list=next");
    const left = board.locator('[data-list="review"]');
    const right = board.locator('[data-list="next"]');
    const map = board.locator("caffold-board-minimap");
    await expect(right.locator(".list-body")).toHaveCSS("width", "208px");
    const footer = right.locator(".footer");
    await footer.focus();
    await publish(page, { ...data, lists: [reviewList, { ...next, joinLeft: true }] });

    const gain = 40 / 2;
    const panel = 208 + gain;
    await expect(right.locator(".list-body")).toHaveCSS("width", `${panel}px`);
    await expect(left.locator(".list-body")).toHaveCSS("width", `${panel}px`);
    await expect(footer).toBeFocused();
    await expect(left).toHaveCSS("border-top-right-radius", "0px");
    await expect(right).toHaveCSS("border-left-width", "0px");
    await expect(right.locator(".list-body")).toHaveCSS("border-top-left-radius", "10px");
    const a = await left.boundingBox();
    const b = await right.boundingBox();
    expect(a.x + a.width).toBeCloseTo(b.x, 1);
    await expect(map.locator(".list .box").last()).toHaveAttribute("width", String(panel));
    await captureReviewScreenshot(page, info, "bond-pair");

    await footer.click();
    await expect(board.locator(".list-reader .list-item-button strong")).toHaveText([titles[1]]);
    await page.keyboard.press("Escape");
    await expect(footer).toBeFocused();

    // The routing obstacle stays put, but each list and its map panel change sides.
    const first = map.locator(".list").first();
    const second = map.locator(".list").last();
    const before = await first.getAttribute("transform");
    const after = await second.getAttribute("transform");
    await publish(page, {
      ...data,
      lists: [{ ...reviewList, column: 1, joinLeft: true }, { ...next, column: 0 }],
    });
    await expect(first).toHaveAttribute("transform", after);
    await expect(second).toHaveAttribute("transform", before);
    expect((await right.boundingBox()).x).toBeCloseTo(a.x, 1);
    await expect(footer).toBeFocused();

    await publish(page, data);
    await expect(right.locator(".list-body")).toHaveCSS("width", "208px");
    await expect(map.locator(".list .box").last()).toHaveAttribute("width", "208");
    expect((await right.boundingBox()).x).toBeCloseTo(b.x + gain, 0);
  },
);

test(
  "a joined list link and title fit only the selected column of a long run",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page }, info) => {
    const lists = Array.from({ length: 11 }, (_, column) => ({
      ...reviewList,
      column,
      position: 10 - column,
      listId: String(column),
      path: `${url}?list=${column}`,
      name: `검수 ${column}`,
      joinLeft: column > 0,
    })).reverse();
    const board = await visit(page, { ...graph, lists, issues: [], edges: [] }, "?list=10");
    const last = board.locator('[data-list="10"]');
    const centerDistance = (el) => {
      const r = el.getBoundingClientRect();
      const v = el.closest(".viewport").getBoundingClientRect();
      return Math.abs(r.x + r.width / 2 - v.x - v.width / 2);
    };
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await expect.poll(() => last.evaluate(centerDistance)).toBeLessThan(1);
    expect((await last.boundingBox()).width).toBeGreaterThan(260);

    await board.locator('[popovertarget="zoom"]').click();
    await board.getByRole("button", { name: "전체 맞춤" }).click();
    await page.keyboard.press("Escape");
    const middle = board.locator('[data-list="5"]');
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await middle.locator(".tab").click();
    await expect.poll(async () => (await middle.boundingBox()).width).toBeGreaterThan(260);
    await expect.poll(() => middle.evaluate(centerDistance)).toBeLessThan(1);
    await expect(middle.locator(".footer")).toBeDisabled();
    await captureReviewScreenshot(page, info, "bond-middle");
  },
);

test(
  "joining lists routes a wire around the entire run and splitting reopens the gap",
  { tag: "@server-changes" },
  async ({ page }, info) => {
    const next = { ...reviewList, listId: "next", column: 1, position: 1, color: "green" };
    const data = {
      ...graph,
      lists: [reviewList, next],
      issues: [
        { ...issues[0], row: -1, column: 0 },
        { ...issues[1], row: 2, column: 1 },
      ],
      edges: [{ sourceNodeId: "i0", targetNodeId: "i1" }],
    };
    const board = await visit(page, data);
    const wire = board.locator(".wire");
    const throughInterior = () =>
      wire.evaluate((line) => {
        const [a, b] = Array.from(line.getRootNode().querySelectorAll(".list-frame"), (el) =>
          el.getBoundingClientRect(),
        );
        const matrix = line.getScreenCTM();
        const length = line.getTotalLength();
        for (let at = 0; at < length; at += 2) {
          const p = line.getPointAtLength(at).matrixTransform(matrix);
          if (p.x > a.left && p.x < b.right && p.y > a.top && p.y < a.bottom) return true;
        }
        return false;
      });
    await expect.poll(throughInterior).toBe(true);
    await publish(page, { ...data, lists: [reviewList, { ...next, joinLeft: true }] });
    await expect.poll(throughInterior).toBe(false);
    await captureReviewScreenshot(page, info, "bond-route");

    await publish(page, data);
    await expect.poll(throughInterior).toBe(true);
  },
);

test(
  "box and list titles start at the interface's reading start whatever their own language",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }, info) => {
    const data = {
      ...graph,
      edges: [],
      boxes: [
        { ...boxes[0], name: "구현 및 검증 · " + "검수 ".repeat(30) },
        { ...boxes[1], name: "متابعة المراجعة" },
      ],
      lists: [
        { ...reviewList, listId: "plan", name: "기획", column: 3 },
        { ...reviewList, name: "مراجعة " + "التطبيق ".repeat(8), column: 4, joinLeft: true, position: 1 },
      ],
      issues: [
        { ...issues[0], row: 0, column: 0, boxId: "build" },
        { ...issues[1], row: 0, column: 1, boxId: "review" },
      ],
    };
    const board = await visit(page, data);
    const tabs = board.locator(".frame > .tab");
    await expect(tabs).toHaveCount(4);

    // Each title's offset from its frame's reading-start edge, the corner and
    // border it draws there, and the direction of its name.
    const placement = () =>
      tabs.evaluateAll((els) =>
        els.map((tab) => {
          const rtl = document.documentElement.dir === "rtl";
          const frame = tab.parentElement.getBoundingClientRect();
          const box = tab.getBoundingClientRect();
          const style = getComputedStyle(tab);
          return [
            Math.round(rtl ? frame.right - box.right : box.left - frame.left),
            style[rtl ? "borderTopRightRadius" : "borderTopLeftRadius"],
            style[rtl ? "borderRightWidth" : "borderLeftWidth"],
            getComputedStyle(tab.querySelector("bdi")).direction,
          ];
        }),
      );

    // A joined title at the divider starts beside it with a square corner.
    // The left list draws that divider, so in RTL its title starts 1px inside.
    const leftToRight = [
      [0, "10px", "1px", "ltr"],
      [0, "10px", "1px", "rtl"],
      [0, "10px", "1px", "ltr"],
      [0, "0px", "0px", "rtl"],
    ];
    const rightToLeft = [
      [0, "10px", "1px", "ltr"],
      [0, "10px", "1px", "rtl"],
      [1, "0px", "0px", "ltr"],
      [0, "10px", "1px", "rtl"],
    ];
    for (const [locale, expected] of [
      ["ko", leftToRight],
      ["ar", rightToLeft],
      ["en", leftToRight],
    ]) {
      await setPageDisplayLocale(page, locale);
      await expect.poll(placement).toEqual(expected);
      for (const tab of [tabs.first(), tabs.last()])
        expect(await tab.locator("bdi").evaluate(truncatedAtEnd)).toBe(true);
    }
    await captureReviewScreenshot(page, info, "titles-rtl");
  },
);

test(
  "label sections group the Labels tab under their headings",
  { tag: ["@all-viewports"] },
  async ({ page }, info) => {
    if (info.project.name === "phone") await page.setViewportSize({ width: 320, height: 640 });
    const board = await visit(page, sectionedBoard(["progress", "scope", "weekly"]));
    const layers = board.locator('[popovertarget="layers"]');
    const panel = board.locator("#layers");
    const headings = panel.locator("h4");
    const sections = panel.locator(".label-section");

    await layers.click();
    await expect(headings).toHaveText(["진행 상태", sectionNames.scope, "주간 점검", "미분류"]);
    await expect(sections.nth(0).locator(".badge")).toHaveText(["진행 중", "검토 중"]);
    await expect(sections.nth(1).locator(".badge")).toHaveText(["배포", "기획"]);
    await expect(sections.nth(2).locator("p")).toHaveText("라벨이 없습니다.");
    await expect(sections.nth(3).locator(".badge")).toHaveCount(16);
    await expect(panel.locator("p")).toHaveCount(1);

    const wraps = await headings
      .nth(1)
      .evaluate((el) => el.offsetHeight > parseFloat(getComputedStyle(el).lineHeight) * 1.5);
    expect(wraps).toBe(true);
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await headings.evaluateAll((els) => els.map((el) => el.tabIndex))).toEqual([-1, -1, -1, -1]);
    const insets = await sections.evaluateAll(sectionInsets);
    const name = insets[0].name;
    expect(name).toBeGreaterThan(0);
    expect(insets).toEqual([{ badge: 0, name }, { badge: 0, name }, { notice: name }, { badge: 0, name }]);
    await captureReviewScreenshot(page, info, "label-sections");

    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await page.locator("html").evaluate((el) => (el.dataset.theme = "dark"));
    await layers.click();
    await expect(headings).toHaveCount(4);
    await captureReviewScreenshot(page, info, "label-sections-dark");

    await setPageDisplayLocale(page, "ar");
    await expect(headings.last()).toHaveText("غير مصنّفة");
    await expect(sections.nth(2).locator("p")).toHaveText("لا توجد تصنيفات.");
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await sections.evaluateAll(sectionInsets)).toEqual(insets);
    await captureReviewScreenshot(page, info, "label-sections-rtl");
  },
);

test(
  "a label section change reorders badges on cards, an open detail and the closed list",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }, info) => {
    const served = { board: sectionedBoard(["progress", "scope", "weekly"]) };
    const board = await visit(page, served.board);
    await serveLabels(page, served);
    const update = async (next) => {
      served.board = next;
      await publish(page, next);
    };

    const card = board.locator('[data-issue="i3"]');
    const tags = board.locator("caffold-issue-dialog .badges .badge");
    await expect(card.locator(".badge")).toHaveText(["진행 중", "기획"]);
    await card.click();
    await expect(tags).toHaveText(["진행 중", "기획"]);
    await captureReviewScreenshot(page, info, "label-sections-detail");
    await update(sectionedBoard(["scope", "progress", "weekly"]));
    await expect(tags).toHaveText(["기획", "진행 중"]);
    await expect(card.locator(".badge")).toHaveText(["기획", "진행 중"]);
    await page.keyboard.press("Escape");
    await expect(board.getByRole("dialog")).toBeHidden();
    await expect(card).toBeFocused();

    const closed = board.locator('[popovertarget="closed"]');
    const closedTags = board.locator(".closed .badge");
    await closed.focus();
    await page.keyboard.press("Enter");
    await expect(closedTags).toHaveText(["기획", "진행 중", "검토 중"]);
    await captureReviewScreenshot(page, info, "label-sections-closed");
    await update(sectionedBoard(["progress", "scope", "weekly"]));
    await expect(closedTags).toHaveText(["진행 중", "검토 중", "기획"]);
    await page.keyboard.press("Escape");
    await expect(closed).toBeFocused();
  },
);

test(
  "renaming a label section preserves the board position and connection paths",
  { tag: ["@server-changes"] },
  async ({ page }) => {
    const order = ["progress", "scope", "weekly"];
    const board = await visit(page, sectionedBoard(order));
    const card = board.locator('[data-issue="i3"]');
    const wire = board.locator(".wire").first();
    await expect(wire).toHaveAttribute("d", /^M/);
    const node = await wire.elementHandle();
    const path = await wire.getAttribute("d");
    const before = await card.boundingBox();

    const headings = board.locator("#layers h4");
    await board.locator('[popovertarget="layers"]').click();
    await expect(headings.first()).toHaveText("진행 상태");
    await publish(page, sectionedBoard(order, { rename: { progress: "작업 상태" } }));
    await expect(headings.first()).toHaveText("작업 상태");
    await expect(wire).toHaveAttribute("d", path);
    expect(await node.evaluate((el) => el.isConnected)).toBe(true);
    expect(await card.boundingBox()).toEqual(before);
  },
);

test(
  "the Labels tab follows each stored section state",
  { tag: ["@server-changes"] },
  async ({ page }, info) => {
    const board = await visit(page, graph);
    const panel = board.locator("#layers");
    const headings = panel.locator("h4");
    const notices = panel.locator("p");
    const badges = panel.locator(".badge");
    await board.locator('[popovertarget="layers"]').click();

    await publish(page, { ...graph, labels: [] });
    await expect(headings).toHaveCount(0);
    await expect(notices).toHaveText(["라벨이 없습니다."]);

    await publish(page, graph);
    await expect(badges).toHaveCount(20);
    await expect(headings).toHaveCount(0);
    await expect(notices).toHaveCount(0);

    await publish(page, sectionedBoard(["progress", "scope", "weekly"]));
    await expect(headings).toHaveText(["진행 상태", sectionNames.scope, "주간 점검", "미분류"]);
    await expect(notices).toHaveText(["라벨이 없습니다."]);
    await captureReviewScreenshot(page, info, "label-sections-live");

    const all = labels.map((_, n) => n);
    const members = { progress: all.slice(0, 10), scope: all.slice(10) };
    await publish(page, sectionedBoard(["progress", "scope"], { members }));
    await expect(headings).toHaveText(["진행 상태", sectionNames.scope]);
    await expect(badges).toHaveCount(20);
    await expect(notices).toHaveCount(0);

    await publish(page, { ...sectionedBoard(["progress", "scope", "weekly"]), labels: [] });
    await expect(headings).toHaveText(["진행 상태", sectionNames.scope, "주간 점검"]);
    await expect(notices).toHaveText(Array(3).fill("라벨이 없습니다."));
    await expect(badges).toHaveCount(0);
  },
);

test(
  "label sections scroll inside the panel and keep their place through a rename",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    const order = ["progress", "scope", "weekly"];
    const board = await visit(page, sectionedBoard(order));
    const panel = board.locator("#layers");
    await board.locator('[popovertarget="layers"]').press("Enter");
    await expect(panel).toBeVisible();

    const last = panel.locator(".badge").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    const offset = await panel.evaluate((el) => el.scrollTop);
    expect(offset).toBeGreaterThan(0);

    await publish(page, sectionedBoard(order, { rename: { progress: "작업 상태" } }));
    await expect(panel.locator("h4").first()).toHaveText("작업 상태");
    expect(await panel.evaluate((el) => el.scrollTop)).toBe(offset);
    await expect(last).toBeInViewport();
  },
);

test(
  "Action Hints in the label sections panel target the tabs and skip read-only headings",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }) => {
    const board = await visit(page, sectionedBoard(["progress", "scope", "weekly"]));
    await expect(board.locator(".card")).toHaveCount(9);
    await activateActionHintIntoPopover(page, "라벨, 박스 및 리스트");
    await expect(board.locator("#layers h4")).toHaveCount(4);

    const hints = popoverActionHintDialog(page);
    await expect(hints.getByRole("button", { name: /박스 선택$/ })).toBeVisible();
    await expect(hints.getByRole("button", { name: /리스트 선택$/ })).toBeVisible();
    await expect(hints.getByRole("button")).toHaveCount(2);
  },
);

test(
  "switching the layers tabs by keyboard redraws label sections and Escape returns focus",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }) => {
    const board = await visit(page, sectionedBoard(["progress", "scope", "weekly"]));
    const layers = board.locator('[popovertarget="layers"]');
    const panel = board.locator("#layers");
    const headings = panel.locator("h4");
    await layers.focus();
    await page.keyboard.press("Enter");
    await expect(headings).toHaveCount(4);

    await panel.getByRole("button", { name: "박스", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(headings).toHaveCount(0);
    await panel.getByRole("button", { name: "라벨", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(headings).toHaveCount(4);

    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(layers).toBeFocused();
  },
);

const sectionNames = {
  progress: "진행 상태",
  scope: `위임 범위 · 사용자에게 넘기기 전에 앱 검수와 병합 순서를 확인하는 단계 ${"검수".repeat(12)}`,
  weekly: "주간 점검",
};

// Order a snapshot like the server: named sections, their labels, then uncategorized labels.
function sectionedBoard(order, options = {}) {
  const { rename = {}, members = { progress: [1, 3], scope: [4, 0] } } = options;
  const placed = order.flatMap((id) =>
    (members[id] ?? []).map((n, position) => ({ ...labels[n], sectionId: id, position })),
  );
  const taken = new Set(placed.map((l) => l.labelId));
  const ordered = [...placed, ...labels.filter((l) => !taken.has(l.labelId))];
  const rank = new Map(ordered.map((l, i) => [l.labelId, i]));
  return {
    ...graph,
    labels: ordered,
    labelSections: order.map((sectionId, position) => ({
      sectionId,
      position,
      name: rename[sectionId] ?? sectionNames[sectionId],
    })),
    issues: issues.map((i) => ({
      ...i,
      labelIds: i.labelIds.toSorted((a, b) => rank.get(a) - rank.get(b)),
    })),
  };
}

// Details and closed rows read the label order of the latest snapshot.
async function serveLabels(page, served) {
  await page.route("**/api/workspaces/*/closed-issues*", (r) =>
    r.fulfill({ json: { issues: [closedRow(served.board)], nextCursor: null } }),
  );
  await page.route("**/api/workspaces/*/issues/*", (r) => {
    const id = new URL(r.request().url()).pathname.split("/").at(-1);
    const issue = served.board.issues.find((i) => i.issueId === id);
    if (!issue) return r.fallback();
    return r.fulfill({
      json: { ...served.board, edges: [], issues: [{ ...issue, description: "" }], neighbors: [] },
    });
  });
}

function closedRow(board) {
  return {
    issueId: "done",
    title: "라벨 순서를 확인한 닫힌 이슈",
    boxId: null,
    closedAt: new Date(Date.now() - 3600000).toISOString(),
    path: `${url}?issue=done`,
    labels: board.labels.filter((l) => ["0", "1", "3"].includes(l.labelId)),
  };
}

// How far each section's first badge, its label name, or the empty notice starts from the heading's start edge.
function sectionInsets(sections) {
  return sections.map((section) => {
    const rtl = getComputedStyle(section).direction === "rtl";
    const start = (rect) => (rtl ? -rect.right : rect.left);
    const textStart = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return start(range.getBoundingClientRect());
    };
    const heading = start(section.querySelector("h4").getBoundingClientRect());
    const badge = section.querySelector(".badge");
    if (!badge) return { notice: Math.round(textStart(section.querySelector("p")) - heading) };
    return {
      badge: Math.round(start(badge.getBoundingClientRect()) - heading),
      name: Math.round(textStart(badge) - heading),
    };
  });
}

function releaseFlow() {
  const lists = ["구현 및 검증", "앱 검수", "병합 완료"].map((name, index) => ({
    ...reviewList,
    name,
    listId: `stage${index}`,
    column: index - 1,
    row: -2,
    position: index,
    joinLeft: index > 0,
    color: ["blue", "amber", "teal"][index],
    path: `${url}?list=stage${index}`,
  }));
  return {
    ...graph,
    lists,
    boxes: [
      { ...boxes[0], name: "웹사이트" },
      { ...boxes[2], name: "릴리즈 준비" },
    ],
    issues: [
      {
        ...issues[0],
        title: "첫 화면 문구 검토",
        row: 0,
        column: -1,
        boxId: "build",
        taskId: null,
      },
      { ...issues[1], title: "소개 영상 제작", row: 1, column: -1, boxId: "build", taskId: null },
      { ...issues[2], title: "배포 전 확인", row: 0, column: 0, boxId: "merge", taskId: null },
      { ...issues[3], title: "영상 삽입 확인", row: 1, column: 0, boxId: "merge", taskId: null },
      { ...queue[4], title: "홈페이지 구현", listId: "stage0", listPosition: 0 },
      { ...queue[5], title: "폰에서 직접 확인", listId: "stage1", listPosition: 0 },
    ],
    edges: [
      ["build", "merge"],
      ["i1", "i3"],
      ["stage1", "merge"],
      ["stage0", "stage1"],
      ["stage1", "stage2"],
      ["stage0", "stage2"],
      ["i4", "i3"],
    ].map(titleEdge),
  };
}

async function fitFlow(page, board) {
  await board.locator('[popovertarget="zoom"]').click();
  await board.getByRole("button", { name: "전체 맞춤" }).click();
  await page.keyboard.press("Escape");
}

// Compare SVG and HTML in screen coordinates, including fractional zoom.
function hitsBorder(wire, [selector, end]) {
  const target = wire.getRootNode().querySelector(selector).getBoundingClientRect();
  const point = wire
    .getPointAtLength(end ? wire.getTotalLength() : 0)
    .matrixTransform(wire.getScreenCTM());
  const dx = Math.min(point.x - target.left, target.right - point.x);
  const dy = Math.min(point.y - target.top, target.bottom - point.y);
  return Math.abs(Math.min(dx, dy)) < 1;
}

test(
  "one internal connection opens space across a row of parallel checks",
  { tag: "@server-changes" },
  async ({ page }) => {
    const checks = Array.from({ length: 7 }, (_, i) =>
      titleCard(`i${i}`, `점검 ${i + 1}`, 0, i - 3, "review"),
    );
    const data = {
      ...graph,
      boxes: [boxes[0], { ...boxes[1], parentBoxId: "build" }],
      issues: [
        titleCard("request", "점검 요청", -1, 0, "build"),
        ...checks,
        titleCard("summary", "회신 정리", 1, 0, "build"),
      ],
      edges: checks.flatMap(({ issueId }) => [
        titleEdge(["request", issueId]),
        titleEdge([issueId, "summary"]),
      ]),
    };
    const board = await visit(page, data);
    const wires = board.locator(".wire");
    await expect(wires).toHaveCount(14);
    await fitFlow(page, board);

    const gaps = () =>
      board.locator('.card[data-issue^="i"]').evaluateAll((cards) => {
        const rects = cards.map((card) => card.getBoundingClientRect());
        const zoom = rects[0].width / cards[0].offsetWidth;
        return rects.slice(1).map((r, i) => Math.round((r.left - rects[i].right) / zoom));
      });
    await expect.poll(gaps).toEqual(Array(6).fill(12));
    await publish(page, { ...data, edges: [...data.edges, titleEdge(["i1", "i2"])] });
    await expect(wires).toHaveCount(15);
    await expect.poll(gaps).toEqual(Array(6).fill(40));
    await publish(page, data);
    await expect(wires).toHaveCount(14);
    await expect.poll(gaps).toEqual(Array(6).fill(12));

    for (const [i, check] of checks.entries()) {
      const selector = `[data-issue="${check.issueId}"]`;
      const incoming = wires.nth(2 * i);
      const outgoing = wires.nth(2 * i + 1);
      await expect.poll(() => incoming.evaluate(hitsBorder, [selector, true])).toBe(true);
      await expect.poll(() => outgoing.evaluate(hitsBorder, [selector, false])).toBe(true);
    }

    const detailRequest = page.waitForRequest("**/api/workspaces/*/issues/i0");
    await board.locator('[data-issue="i0"]').click();
    await detailRequest;
    await expect(board.getByRole("dialog")).toBeVisible();
  },
);

test(
  "a box keeps its own row heights and opens both gaps for a wire to the center",
  { tag: "@server-changes" },
  async ({ page }) => {
    const cards = Array.from({ length: 9 }, (_, i) =>
      titleCard(`doc${i}`, `Document ${i + 1}`, Math.floor(i / 3) - 1, i % 3 - 1, "review"),
    );
    const neighbor = titleCard("other", "Check documentation and video links on mobile and desktop", -1, 2);
    const reviewLabels = ["Planning", "In progress", "Frontend", "Localization", "Docs"].map(
      (name, i) => ({ ...labels[i], name }),
    );
    const data = {
      ...graph,
      boxes: [{ ...boxes[1], name: "App review" }],
      labels: reviewLabels,
      issues: [...cards, { ...neighbor, labelIds: reviewLabels.map((label) => label.labelId) }],
      edges: [titleEdge(["other", "doc2"])],
    };
    const board = await visit(page, data);
    const wire = board.locator(".wire");
    await expect(wire).toHaveCount(1);
    await fitFlow(page, board);

    const gaps = () =>
      board.locator('.card[data-issue="doc0"]').evaluate((first) => {
        const rect = (id) =>
          first.getRootNode().querySelector(`[data-issue="${id}"]`).getBoundingClientRect();
        const top = first.getBoundingClientRect();
        const zoom = top.width / first.offsetWidth;
        return [
          Math.round((rect("doc1").left - top.right) / zoom),
          Math.round((rect("doc3").top - top.bottom) / zoom),
        ];
      });
    await expect.poll(gaps).toEqual([12, 12]);
    await publish(page, { ...data, edges: [titleEdge(["other", "doc4"])] });
    await expect.poll(gaps).toEqual([40, 40]);
    await expect.poll(() => wire.evaluate(hitsBorder, ['[data-issue="doc4"]', true])).toBe(true);

    const crossesNeighbor = () =>
      wire.evaluate((path) => {
        const neighbors = path.getRootNode().querySelectorAll('.card[data-issue^="doc"]:not([data-issue="doc4"])');
        const rects = Array.from(neighbors, (card) => card.getBoundingClientRect());
        const matrix = path.getScreenCTM();
        const length = path.getTotalLength();
        for (let at = 0; at < length; at++) {
          const p = path.getPointAtLength(at).matrixTransform(matrix);
          if (rects.some((r) => p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom))
            return true;
        }
        return false;
      });
    await expect.poll(crossesNeighbor).toBe(false);

    await publish(page, data);
    await expect.poll(gaps).toEqual([12, 12]);
    await expect.poll(() => wire.evaluate(hitsBorder, ['[data-issue="doc2"]', true])).toBe(true);
  },
);

test(
  "a box and its only card reach separate points on the next box",
  { tag: "@server-steady" },
  async ({ page }, info) => {
    const board = await visit(page, {
      ...graph,
      boxes: [boxes[0], boxes[2]],
      issues: [
        titleCard("video", "소개 영상 제작", 0, 0, "build"),
        titleCard("verify", "배포 전 확인", 0, 1, "merge"),
      ],
      edges: [["build", "merge"], ["video", "merge"]].map(titleEdge),
    });
    const wires = board.locator(".wire");
    await expect(wires).toHaveCount(2);
    await fitFlow(page, board);

    const target = '.frame:has(> [data-box="merge"])';
    for (const wire of await wires.all()) {
      expect(await wire.evaluate(hitsBorder, [target, true])).toBe(true);
    }
    expect(await wires.evaluateAll(verticalGap, [0, 1, true])).toBeGreaterThan(8);
    await captureReviewScreenshot(page, info, "node-converge");
  },
);

test(
  "box and member wires use separate borders and a joined middle list keeps its external link",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const flow = releaseFlow();
    const board = await visit(page, { ...flow, edges: [] });
    const wires = board.locator(".wire");
    const map = board.locator("caffold-board-minimap");
    const middle = board.locator('[data-list="stage1"]');
    await expect(middle).toBeVisible();
    const original = await middle.boundingBox();
    await publish(page, flow);
    await expect(wires).toHaveCount(3);
    await expect(map.locator("path:not(.frame)")).toHaveCount(3);
    expect(await middle.boundingBox()).toEqual(original);
    await fitFlow(page, board);

    const site = '.frame:has(> [data-box="build"])';
    const release = '.frame:has(> [data-box="merge"])';
    const stage = '[data-list="stage1"]';
    for (const [index, start, end] of [
      [0, site, release],
      [1, '[data-issue="i1"]', '[data-issue="i3"]'],
      [2, stage, release],
    ]) {
      await expect.poll(() => wires.nth(index).evaluate(hitsBorder, [start, false])).toBe(true);
      expect(await wires.nth(index).evaluate(hitsBorder, [end, true])).toBe(true);
    }
    expect(await board.locator(".viewport").evaluate(titleCrossings)).toEqual([]);
    await captureReviewScreenshot(page, info, "node-release");

    await page.locator("html").evaluate((el) => (el.dataset.theme = "dark"));
    await captureReviewScreenshot(page, info, "node-dark");
    await page.locator("html").evaluate((el) => (el.dataset.theme = "light"));

    await publish(page, { ...flow, lists: flow.lists.map((l) => ({ ...l, joinLeft: false })) });
    await expect(wires).toHaveCount(6);
    await expect(map.locator("path:not(.frame)")).toHaveCount(6);
    await fitFlow(page, board);

    // The direct first-to-last wire must separate at both ends from the two shorter wires.
    expect(await wires.evaluateAll(verticalGap, [3, 5, false])).toBeGreaterThan(8);
    expect(await wires.evaluateAll(verticalGap, [4, 5, true])).toBeGreaterThan(8);
    await captureReviewScreenshot(page, info, "node-split");

    // Detach the third list alone. Only the first pair stays hidden.
    await publish(page, {
      ...flow,
      lists: flow.lists.map((l, i) => ({ ...l, joinLeft: i === 1 })),
    });
    await expect(wires).toHaveCount(5);
    await expect(map.locator("path:not(.frame)")).toHaveCount(5);
    await captureReviewScreenshot(page, info, "node-pair");

    const inbound = {
      ...flow,
      edges: [
        ["merge", "stage1"],
        ["stage2", "stage0"],
      ].map(titleEdge),
    };
    await publish(page, inbound);
    await expect(wires).toHaveCount(1);
    await expect.poll(() => wires.evaluate(hitsBorder, [stage, true])).toBe(true);
    await captureReviewScreenshot(page, info, "node-inbound");

    const swapped = flow.lists.map((l, i) => ({ ...l, listId: flow.lists[(i + 1) % 3].listId }));
    await publish(page, { ...inbound, lists: swapped });
    await expect.poll(() => wires.evaluate(hitsBorder, [stage, true])).toBe(true);
  },
);

// Measure separation in board units so fitting a narrow screen does not change it.
function verticalGap(wires, [first, second, end]) {
  const y = (wire) => wire.getPointAtLength(end ? wire.getTotalLength() : 0).y;
  return Math.abs(y(wires[first]) - y(wires[second]));
}

test(
  "empty lists connect and a hidden box is reachable from issue details before it gains a member",
  { tag: "@all-viewports" },
  async ({ page }, info) => {
    const flow = releaseFlow();
    const lists = flow.lists.map((l) => ({ ...l, joinLeft: false, row: 0 }));
    const data = {
      ...flow,
      lists,
      issues: [],
      edges: [
        ["stage0", "stage1"],
        ["stage1", "stage2"],
      ].map(titleEdge),
    };
    const board = await visit(page, data);
    const wires = board.locator(".wire");
    await expect(wires).toHaveCount(2);
    await fitFlow(page, board);
    await captureReviewScreenshot(page, info, "node-empty");

    const issue = { ...issues[4], title: "프로덕션 배포", row: 2, taskId: null };
    const connected = {
      ...data,
      issues: [issue],
      edges: [
        ...data.edges,
        ...[
          ["stage1", "i4"],
          ["i4", "merge"],
        ].map(titleEdge),
      ],
    };
    await page.route("**/api/workspaces/*/issues/i4", (r) =>
      r.fulfill({
        json: {
          ...connected,
          issues: [{ ...issue, description: "앱 검수를 마치면 릴리즈 준비로 넘긴다." }],
          edges: connected.edges.slice(2),
          neighbors: [],
        },
      }),
    );
    await publish(page, connected);
    await expect(wires).toHaveCount(3);
    await fitFlow(page, board);
    const card = board.locator('[data-issue="i4"]');
    await card.click();
    const dialog = board.locator("caffold-issue-dialog .body");
    await expect(dialog.getByText("앱 검수", { exact: true })).toBeVisible();
    const box = dialog.getByText("릴리즈 준비", { exact: true });
    await expect(box).toBeVisible();
    await captureReviewScreenshot(page, info, "node-detail");
    await box.click();
    await expect(
      board.locator("#layers .box-row").filter({ hasText: "릴리즈 준비" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await publish(page, {
      ...connected,
      issues: [issue, { ...issues[0], boxId: "merge", row: 2, column: 1 }],
    });
    await expect(wires).toHaveCount(4);
    await fitFlow(page, board);
    await captureReviewScreenshot(page, info, "node-restored");
    await card.click();
    await dialog.getByText("앱 검수", { exact: true }).click();
    await expect(dialog).toBeHidden();
  },
);

test(
  "connections with the same name keep their kind and open their own target",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }) => {
    const name = closed[0].title;
    const issue = { ...issues[4], row: 0, column: 0, taskId: null };
    const data = {
      ...graph,
      issues: [issue],
      lists: [{ ...reviewList, name, column: 8 }],
      boxes: [{ ...boxes[2], name }],
      edges: [["review", "i4"], ["i4", "merge"]].map(titleEdge),
    };
    const board = await visit(page, data);
    await page.route("**/api/workspaces/*/issues/i4", (route) =>
      route.fulfill({
        json: {
          ...data,
          issues: [{ ...issue, description: "" }],
          edges: [...data.edges, titleEdge(["i4", closed[0].issueId])],
          neighbors: [closed[0]],
        },
      }),
    );

    const card = board.locator('[data-issue="i4"]');
    await card.click();
    const body = board.locator("caffold-issue-dialog .body");
    const incoming = body.locator("section").filter({ hasText: "들어오는 연결" });
    const outgoing = body.locator("section").filter({ hasText: "나가는 연결" });
    const list = incoming.getByRole("button", { name: `리스트 ${name}`, exact: true });
    const box = outgoing.getByRole("button", { name: `박스 ${name}`, exact: true });
    const past = outgoing.getByRole("button", { name: `${name} 닫힌 이슈`, exact: true });
    await expect(list).toBeVisible();
    await expect(box).toBeVisible();
    await expect(past).toBeVisible();

    await waitForDialogMotion(board.getByRole("dialog", { name: "이슈", exact: true }));
    await page.keyboard.press("f");
    const hints = actionHintDialog(page);
    await expect(hints.getByLabel(name)).toHaveCount(3);
    await page.keyboard.press("Escape");
    await expect(hints).toBeHidden();

    await past.press("Enter");
    await expect(body.getByRole("button", { name: "영구 삭제" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(body).toBeHidden();

    await card.click();
    await box.press("Enter");
    await expect(board.locator("#layers .box-row").filter({ hasText: name })).toBeVisible();
    await page.keyboard.press("Escape");

    await card.click();
    const frame = board.locator('[data-list="review"]');
    await expect(frame).not.toBeInViewport();
    await list.press("Enter");
    await expect(body).toBeHidden();
    await expect(frame).toBeInViewport({ ratio: 1 });
  },
);

test(
  "a list member regains its own wire on the canvas without redirecting through its former list",
  { tag: "@all-viewports" },
  async ({ page }, info) => {
    const list = { ...reviewList, name: "출시 후보", color: "teal" };
    const card = { ...issues[0], title: "모바일 영상 재생 확인", column: 0, row: 2, taskId: null };
    const member = { ...queue[2], title: "실기기에서 확인", listPosition: 0, taskId: null };
    const frame = { ...boxes[2], name: "정식 배포" };
    const data = {
      ...graph,
      lists: [list],
      boxes: [frame],
      issues: [
        member,
        card,
        {
          ...issues[1],
          row: 3,
          column: 0,
          boxId: "merge",
          title: "릴리즈 노트 게시",
          taskId: null,
        },
      ],
      edges: [
        ["review", "i0"],
        ["i0", "merge"],
        ["i2", "i0"],
      ].map(titleEdge),
    };
    const board = await visit(page, data);
    const wires = board.locator(".wire");
    await expect(wires).toHaveCount(2);
    await board.locator(".tool[aria-pressed]").click();
    await fitFlow(page, board);
    await captureReviewScreenshot(page, info, "node-column");

    await publish(page, {
      ...data,
      issues: [
        { ...member, row: 2, column: -1, listId: null, listPosition: null },
        ...data.issues.slice(1),
      ],
    });
    await expect(wires).toHaveCount(3);
    await fitFlow(page, board);
    const source = '[data-issue="i2"]';
    await expect.poll(() => wires.last().evaluate(hitsBorder, [source, false])).toBe(true);
    await captureReviewScreenshot(page, info, "node-card");
    await publish(page, data);
    await expect(wires).toHaveCount(2);
  },
);

test(
  "one box can surround joined columns while its sibling keeps its own link and endpoint",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const flow = releaseFlow();
    const data = {
      ...flow,
      boxes: [
        { ...boxes[0], name: "개발", parentBoxId: "site" },
        { ...boxes[2], name: "공개 준비", parentBoxId: "site" },
        { boxId: "site", name: "웹사이트 전환", color: "teal" },
      ],
      lists: flow.lists.map((l) => ({ ...l, row: 0, parentBoxId: "build" })),
      issues: [
        ...flow.issues.filter((i) => i.listId),
        titleCard("check", "소개 영상 확인", 0, 2, "merge"),
        titleCard("publish", "문서 공개", 1, 2, "merge"),
      ],
      edges: [["build", "merge"], ["stage1", "check"], ["stage0", "stage2"]].map(titleEdge),
    };
    const board = await visit(page, data, "?box=site");
    const outer = board.locator(".world .frame").filter({ has: page.locator('[data-box="site"]') });
    const viewport = board.locator(".viewport");
    const centered = (frame) => frame.evaluate((el) => {
      const b = el.getBoundingClientRect(), v = el.closest(".viewport").getBoundingClientRect();
      return Math.max(Math.abs(b.x + b.width / 2 - v.x - v.width / 2), Math.abs(b.y + b.height / 2 - v.y - v.height / 2));
    });
    await expect(board.locator(".wire")).toHaveCount(2);
    await expect.poll(() => centered(outer)).toBeLessThan(2);
    await expect(board.locator("caffold-board-minimap rect.frame")).toHaveCount(3);
    await expect(board.locator("caffold-board-minimap path.frame")).toHaveCount(3);
    expect(await viewport.evaluate(titleCrossings)).toEqual([]);
    await expect(outer).toBeInViewport({ ratio: 0.99 });
    await captureReviewScreenshot(page, info, "nested-joined");

    const inner = board.locator(".world .frame").filter({ has: page.locator('[data-box="merge"]') });
    await inner.locator(".tab").click();
    await expect.poll(() => centered(inner)).toBeLessThan(2);
    await captureReviewScreenshot(page, info, "nested-child");
  },
);

test(
  "a box with an empty list is navigable and becomes empty only after its list leaves",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }, info) => {
    const data = {
      ...graph,
      boxes: [{ ...boxes[0], parentBoxId: "merge" }, boxes[2]],
      lists: [{ ...reviewList, column: 4, parentBoxId: "build" }],
      issues: [],
      edges: [],
    };
    const board = await visit(page, data, "?box=merge");
    const title = board.locator('[data-box="merge"]');
    await expect(title).toBeInViewport();
    await board.locator('[popovertarget="layers"]').click();
    const panel = board.locator("#layers");
    await panel.getByRole("button", { name: "박스", exact: true }).click();
    const rows = panel.locator("button.box-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.last()).toContainText("0");
    await captureReviewScreenshot(page, info, "nested-zero");

    await publish(page, { ...data, boxes: [boxes[0], boxes[2]] });
    await expect(rows).toHaveCount(1);
    await expect(title).toHaveCount(0);
    await expect(board.locator('[data-box="build"]')).toHaveCount(1);

    await publish(page, data);
    await expect(rows).toHaveCount(2);
    await expect(title).toBeInViewport();

    await publish(page, { ...data, lists: [{ ...data.lists[0], parentBoxId: null }] });
    await expect(panel.locator(".empty-box")).toHaveCount(2);
    await expect(title).toHaveCount(0);
    await publish(page, data);
    await rows.last().focus();
    await page.keyboard.press("Enter");
    await expect(panel).toBeHidden();
    await expect(title).toBeInViewport();
    await captureReviewScreenshot(page, info, "nested-empty-list");
  },
);

test(
  "a highlighted card shares the first content line with a list but keeps its own following rows",
  { tag: "@server-changes" },
  async ({ page }, info) => {
    const data = {
      ...graph,
      boxes: [
        { ...boxes[0], name: "Outreach" },
        { ...boxes[1], name: "Priority", parentBoxId: "build" },
      ],
      lists: [
        { ...reviewList, listId: "queue", path: `${url}?list=queue`, name: "Backlog", column: -1, rowSpan: 3 },
      ],
      issues: [
        titleCard("intro", "Introduction", 0, 0, "build"),
        titleCard("show", "Show GN", 0, 1, "review"),
        titleCard("blog", "Devlog", 0, 2, "build"),
        titleCard("next", "Community", 1, 1, "build"),
        titleCard("last", "Newsletter", 2, 1, "build"),
      ],
      edges: [],
    };
    const board = await visit(page, data);
    const graphView = board.locator(".world");
    await expect(graphView.locator('[data-box="review"]')).toBeVisible();
    await fitFlow(page, board);

    const placement = () => graphView.evaluate((world) => {
      const rect = (selector) => world.querySelector(selector).getBoundingClientRect();
      const card = (id) => rect(`[data-issue="${id}"]`);
      const highlight = rect('.frame:has(> [data-box="review"])');
      const top = card("show").top;
      const zoom = card("show").width / world.querySelector('[data-issue="show"]').offsetWidth;
      const offsets = [card("intro").top, card("blog").top, rect(".list-body").top];
      return {
        aligned: offsets.every((y) => Math.abs(y - top) < 1),
        middle: Math.round((card("next").top - highlight.bottom) / zoom),
        bottom: Math.round((card("last").top - card("next").bottom) / zoom),
      };
    });
    const tight = { aligned: true, middle: 12, bottom: 12 };
    await expect.poll(placement).toEqual(tight);
    await captureReviewScreenshot(page, info, "board-grid");

    await publish(page, { ...data, edges: [titleEdge(["show", "next"])] });
    await expect.poll(placement).toEqual({ aligned: true, middle: 40, bottom: 40 });
    const wire = board.locator(".wire");
    await expect.poll(() => wire.evaluate(hitsBorder, ['[data-issue="show"]', false])).toBe(true);
    await expect.poll(() => wire.evaluate(hitsBorder, ['[data-issue="next"]', true])).toBe(true);
    await publish(page, data);
    await expect.poll(placement).toEqual(tight);
  },
);
