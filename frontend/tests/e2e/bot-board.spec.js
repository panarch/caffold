import { expect, test } from "@playwright/test";
import { activateActionHintIntoPopover, popoverActionHintDialog } from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import {
  activeListTask,
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "./support/task-fixtures.js";
import { setPageDisplayLocale } from "./support/display-locale.js";

const botId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d91";
const taskId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d93";
const url = `/bots/${botId}/board`;
const task = {
  botId,
  taskId,
  ...canonicalTaskState("idle"),
  title: "Caffold PM",
  cwd: "data/bots/private",
  cwdPath: "data/bots/private",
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
  closedAt: null,
  path: `${url}?issue=i${i}`,
}));
const edges = [
  [3, 0],
  [0, 1, 11],
  [1, 2, 16],
  [2, 5, 14],
  [3, 4, 17],
  [4, 5, 12],
  [3, 6],
  [6, 7, 15],
  [7, 5, 13],
  [5, 8, 18],
].map(([a, b, l]) => ({
  sourceIssueId: `i${a}`,
  targetIssueId: `i${b}`,
  labelId: l == null ? null : String(l),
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
const graph = { botId, issues, labels, edges, tasks };
const schedule = {
  scheduleId: "daily",
  issueId: "i8",
  name: "배포 후 상태 확인",
  startLocal: "2026-12-16T09:00",
  timeZone: "Asia/Seoul",
  nextRunAt: "2026-12-16T00:00:00Z",
  recurrence: { frequency: "daily", interval: 1, times: ["09:00"] },
  prompt: "배포 후 **상태** 확인",
};
const closed = Array.from({ length: 23 }, (_, n) => ({
  issueId: `past${n}`,
  title:
    ["홈페이지 개편 범위 합의", "기존 문서와 링크 점검", "브랜드 색상 대비 확인", "배포 환경 조사"][
      n
    ] ?? `이전 이슈 ${n}`,
  labels: [labels[n % 6]],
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
  await page.route(/\/api\/bots(?:\?|$)/, (r) =>
    r.fulfill({ json: [{ ...activeListTask(task), botId }] }),
  );
  await page.route("**/api/bots/*/closed-issues*", (r) => {
    const older = new URL(r.request().url()).searchParams.get("cursor");
    return r.fulfill({
      json: {
        issues: older ? closed.slice(20) : closed.slice(0, 20),
        nextCursor: older ? null : "older",
      },
    });
  });
  await page.route("**/api/bots/*/issues/*", (r) => {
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
  await page.goto(url + query);
  await emitTaskDetailBootstrap(page, detail);
  await page.waitForFunction(
    () =>
      window.__botBoardSource?.readyState === 1 && window.__botScheduleListSource?.readyState === 1,
  );
  await page.evaluate(
    (data) => window.__botScheduleListSource.emit("bot-schedule-list-snapshot", data),
    { botId, schedules: [schedule] },
  );
  await publish(page, board);
  return page.locator("caffold-bot-board");
}
async function publish(page, board) {
  await page.evaluate((data) => window.__botBoardSource.emit("bot-board-snapshot", data), board);
}

test(
  "the board follows the bot and navigates related issues and schedules in one dialog",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const board = await visit(page);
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
    expect(await columns(tools.locator("button.tool"))).toEqual(expected);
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
    await expect(dialog.getByText(names[18], { exact: true })).toBeVisible();
    await captureReviewScreenshot(page, info, "issue");
    await dialog.getByRole("button", { name: /프로덕션 배포/ }).click();
    await expect(dialog.getByRole("button", { name: /배포 후 상태 확인/ })).toBeVisible();
    await dialog.getByRole("button", { name: /배포 후 상태 확인/ }).click();
    await expect(dialog.locator("caffold-copy-value")).toBeVisible();
    await expect(dialog.getByText("상태", { exact: true })).toBeVisible();
    await captureReviewScreenshot(page, info, "schedule");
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
    await expect(board.getByRole("button", { name: "취소" })).toBeFocused();
    await captureReviewScreenshot(page, info, "delete");
    await page.keyboard.press("Escape");
    await expect(board.getByRole("button", { name: "취소" })).toBeHidden();
    await expect(remove).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await tools.locator('[popovertarget="labels"]').click();
    await expect(tools.locator(".badge")).toHaveCount(20);
    await captureReviewScreenshot(page, info, "labels");
    await page.keyboard.press("Escape");
    await page.locator("html").evaluate((el) => (el.dataset.theme = "dark"));
    await captureReviewScreenshot(page, info, "dark");
    await tools.locator('[popovertarget="labels"]').click();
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
    await expect.poll(center).toBeLessThan(-330);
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

test(
  "empty and disconnected boards work without the routing library",
  { tag: "@all-viewports" },
  async ({ page }, info) => {
    const requests = [];
    page.on("request", (r) => {
      if (r.url().includes("@msagl/core")) requests.push(r.url());
    });
    const board = await visit(page, { botId, issues: [], edges: [], tasks: [], labels: [] });
    await expect(board.getByText("열린 이슈가 없습니다.")).toBeVisible();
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
      await expect(board.locator(".tool svg")).toHaveCount(3);
    }
    await captureReviewScreenshot(page, info, "rtl");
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
    await board.locator('[data-issue="i4"]').click();
    await expect(board.locator("caffold-content-dialog .body").getByRole("button", { name: /배포 전 통합 검수/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await captureReviewScreenshot(page, info, "library-error");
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
  await page.route("**/api/bots/*/issues/past0", (route) =>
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
  await page.route("**/api/bots/*/issues/past0", (r) =>
    r.fulfill({ json: { ...graph, issues: [{ ...issues[0], issueId: "past0" }], neighbors: [] } }),
  );
  await page.evaluate(
    (botId) => window.__botBoardSource.emit("bot-board-invalidated", { botId }),
    botId,
  );
  await expect(confirm).toBeHidden();
  await expect(board.getByRole("button", { name: "영구 삭제" })).toHaveCount(0);
  await expect(board.getByRole("button", { name: "보드에서 찾기" })).toBeVisible();
  await page.keyboard.press("Escape");
  const waiting = Promise.withResolvers();
  const response = Promise.withResolvers();
  await page.route("**/api/bots/*/issues/i4", async (r) => {
    waiting.resolve();
    await response.promise;
    await r.fulfill({ json: { ...graph, issues: [issues[4]], neighbors: [] } }).catch(() => {});
  });
  await board.locator('[data-issue="i4"]').click();
  await waiting.promise;
  await page.keyboard.press("Escape");
  await expect(board.getByRole("dialog")).toBeHidden();
  await board.locator('[data-issue="i5"]').click();
  response.resolve();
  await expect(board.locator("caffold-content-dialog .body").getByRole("button", { name: /프로덕션 배포/ })).toBeVisible();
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
      expect(await centers(board.locator("button.tool"))).toEqual(expected);
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    const swapped = issues.map((i) => (i.issueId === "i4" ? { ...i, row: -3, column: -2 } : i));
    await publish(page, {
      ...graph,
      issues: swapped,
      edges: [...edges, { sourceIssueId: "i5", targetIssueId: "i4", labelId: "11" }],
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
  "a dense graph with reciprocal edges fits in view and keeps the long label on one line",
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
    const links = pairs.map(([from, to], index) => ({
      sourceIssueId: `i${from}`,
      targetIssueId: `i${to}`,
      labelId: index === 1 ? "18" : index % 3 ? null : "2",
    }));
    const board = await visit(page, { ...graph, issues: cells, edges: links });
    await expect(board.locator(".wire")).toHaveCount(20);
    await expect(board.locator(".card")).toHaveCount(15);
    const long = board.locator(".edge.edge-label").getByText(names[18]);
    await expect(long).toBeVisible();
    expect(
      await long.evaluate((el) => {
        const b = el.closest(".badge");
        return b.scrollWidth > b.clientWidth && getComputedStyle(b).whiteSpace === "nowrap";
      }),
    ).toBe(true);
    await board.locator('[popovertarget="zoom"]').click();
    await board.getByRole("button", { name: "전체 맞춤" }).click();
    await page.keyboard.press("Escape");
    for (const item of await board.locator(".card,.edge.edge-label").all())
      await expect(item).toBeInViewport({ ratio: 0.99 });
    await captureReviewScreenshot(page, info, "dense");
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
  await page.route("**/api/bots/*/issues/i4", (request) => request.fulfill({
    json: { ...graph, issues: [{ ...issues[4], description: `[검수 위치](${url}?issue=i4)` }], neighbors: [] },
  }));
  const distance = () => card.evaluate(el => {
    const box = el.getBoundingClientRect();
    const parent = el.closest(".viewport").getBoundingClientRect();
    return Math.abs(box.x + box.width / 2 - parent.x - parent.width / 2);
  });
  await expect.poll(distance).toBeLessThan(2);
  await publish(page, {...graph, issues: issues.map((issue, i) => i === 4 ? {...issue, column: -1} : i === 3 ? {...issue, column: 0} : issue)});
  await expect.poll(distance).toBeGreaterThan(330);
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
  await publish(page, {botId, issues: [], labels: [], tasks: [], edges: []});
  await page.evaluate(data => window.__failedBoard.emit("bot-board-snapshot", data), graph);
  await expect(board.getByText("열린 이슈가 없습니다.")).toBeVisible();
  await expect(retry).toBeHidden();
});
