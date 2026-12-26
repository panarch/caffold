// Bots in several workspaces with schedules in Seoul time, answered for the
// days each request asks for. What a schedule has before the server's time is
// its runs, the rest its reservations.

import { askedDays, countByDay, runPage } from "./schedule-days-fixture.js";
import { canonicalTaskState } from "./task-fixtures.js";

export const CALENDAR_NOW = Date.parse("2026-12-24T13:30:00+09:00");

const ZONE = "+09:00";
const DAY = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

const BOTS = [
  ["pm", "🤖 Caffold PM", "Caffold"],
  ["planner", "🗓️ 캘린더 기획", "Caffold"],
  ["release", "릴리즈 도우미", "Caffold"],
  ["gluesql", "🧊 GlueSQL PM", "GlueSQL"],
  ["docs", "문서 관리", "GlueSQL"],
  ["geam", "🌱 Geam PM", "Geam"],
  ["daily", "☀️ 일상 봇", "일상"],
  ["shopping", "🛒 쇼핑 도우미", "일상"],
];

// A weekly schedule names its days, a single one its date.
const SCHEDULES = [
  ["pm", "CLI 점검", "09:00", ["MO", "TH"], "지난 점검 이후 새로 나온 CLI 버전을 확인해 줘. 기존 작업에 영향을 줄 변경이 있으면 알려 줘."],
  ["pm", "새 이슈 분류", "09:30", ["TU"], "최근 일주일 동안 등록된 이슈에서 재현이 필요한 항목과 기능 제안을 구분해 줘."],
  ["pm", "PR 검토", "11:00", ["MO", "WE", "FR"], "리뷰를 기다리는 PR을 확인하고, 답변이 필요한 항목부터 알려 줘."],
  ["pm", "문서 링크 검사", "16:00", ["TH"], "사용 설명서와 시작 가이드의 링크를 확인하고 열리지 않는 주소를 정리해 줘."],
  ["pm", "주간 정리", "17:00", ["FR"], "이번 주에 병합한 변경과 다음 주로 이어지는 일을 정리해 줘."],
  ["pm", "주간 계획", "18:30", ["SU"], "다음 주에 예정된 검수와 릴리즈 일정을 보드에서 확인해 줘."],
  ["pm", "웹사이트 검수", "14:00", "2026-12-02", "휴대폰에서 첫 화면과 다운로드 링크를 확인해 줘."],
  ["pm", "설치 안내 확인", "10:30", "2026-12-10", "설치 단계와 화면 예시가 일치하는지 확인해 줘."],
  ["pm", "기여자 목록 확인", "14:00", "2026-12-15", "이번 버전에 처음 기여한 분들을 확인해 줘."],
  ["pm", "릴리즈 준비", "15:00", "2026-12-18", "릴리즈 전에 남은 검수 항목을 정리해 줘."],
  ["pm", "변경점 검토", "10:30", "2026-12-24", "최근 병합한 변경 중 릴리즈 노트에 포함할 항목을 골라 줘."],
  ["pm", "빌드 확인", "11:30", "2026-12-24", "macOS와 Linux 빌드 결과를 확인해 줘. 실패한 작업이 있으면 해당 로그를 연결해 줘."],
  ["pm", "시연 자료 확인", "14:00", "2026-12-24", "시연에 사용할 보드와 발표 자료를 확인하고 바로 열 수 있는 링크를 모아 줘."],
  ["pm", "릴리즈 노트 정리", "17:30", "2026-12-24", "이번 릴리즈에서 사용자에게 안내할 변화와 직접 조치할 내용을 구분해 줘."],
  ["pm", "모바일 검수", "15:00", "2026-12-28", "휴대폰에서 캘린더를 열고 긴 이름이 어떻게 보이는지 확인해 줘."],
  ["pm", "연말 회고 발표 자료 정리", "13:00", "2026-12-31", "올해 주요 릴리즈를 월별로 정리해 줘."],
  ["planner", "목업 피드백 정리", "15:00", ["WE"], "이번 주에 캘린더 목업을 보며 남긴 의견과 다음에 확인할 내용을 정리해 줘."],
  ["planner", "모바일 시안 검토", "15:30", "2026-12-24", "캘린더에서 제목이 긴 일정과 하루에 여러 건이 잡힌 날짜를 확인해 줘."],
  ["release", "배포 확인", "18:00", ["FR"], "이번 주에 공개된 버전의 설치 파일이 모두 올라왔는지 확인해 줘."],
  ["gluesql", "CI 점검", "09:00", ["MO"], "지난 주말에 실패한 워크플로와 관련 PR을 모아 줘."],
  ["gluesql", "리뷰 대기 목록", "10:00", ["TH"], "내가 확인할 차례인 PR을 오래 기다린 순으로 알려 줘."],
  ["docs", "예제 확인", "14:30", ["TU"], "문서의 SQL 예제가 현재 버전에서 동작하는지 확인해 줘."],
  ["geam", "주간 회고", "16:30", ["FR"], "이번 주 언어 설계 논의에서 합의된 내용과 열린 질문을 나눠 줘."],
  ["daily", "출발 준비", "08:00", "2026-12-24", "시연에 쓸 자료와 출발 전에 챙겨야 할 물품을 확인해 줘."],
  ["daily", "내일 일정 정리", "20:00", ["SU"], "내일 준비할 일과 필요한 자료를 정리해 줘."],
  ["shopping", "정기 주문 확인", "12:00", ["SA"], "다음 배송일과 이번 주에 바뀐 주문 내역이 있는지 알려 줘."],
];

export function schedule(botId, name, times, days, prompt = `${name} 요청`, detail = {}) {
  const weekdays = Array.isArray(days) ? days : null;
  const clocks = [times].flat();
  return {
    scheduleId: `${botId}-${name}`.replaceAll(" ", "-"),
    botId,
    name,
    times: clocks,
    days,
    detail: {
      name,
      prompt,
      startLocal: `${weekdays ? "2026-11-02" : days}T${clocks[0]}`,
      timeZone: "Asia/Seoul",
      recurrence: weekdays && {
        frequency: "weekly",
        interval: 1,
        weekStart: "MO",
        weekdays: weekdays.map((day) => ({ day })),
        times: clocks,
      },
      active: true,
      nextRunAt: null,
      previousScheduleId: null,
      nextScheduleId: null,
      ...detail,
    },
  };
}

// Answers the calendar and the schedules in it from a state a test can change.
export async function mockScheduleCalendar(page, overrides = {}) {
  const state = {
    now: CALENDAR_NOW,
    bots: BOTS.map(([botId, title, workspace]) => ({ botId, title, workspace })),
    schedules: SCHEDULES.map((row) => schedule(...row)),
    // By the planned time of a run: when it was requested, and how it went.
    runs: {
      "pm-CLI-점검@2026-12-24T09:00": { attemptedAt: "2026-12-24T09:07" },
      "pm-PR-검토@2026-12-21T11:00": {
        result: "rejected",
        reason: "선택한 모델을 사용할 수 없습니다.",
      },
      "pm-기여자-목록-확인@2026-12-15T14:00": {
        result: "unconfirmed",
        reason: "요청 결과를 확인하지 못했습니다.",
      },
    },
    requests: [],
    runRequests: [],
    ...overrides,
  };

  await page.route(/\/api\/workspaces(?:\?|$)/, (route) =>
    route.fulfill({ json: workspaces(state.bots) }));
  await page.route(/\/api\/tasks\/[^/]+-task(?:\?|$)/, (route) =>
    route.fulfill({ json: conversation(route.request().url().match(/tasks\/([^/?]+)/)[1]) }));
  await page.route(/\/api\/schedule-calendar\?/, (route) => {
    const query = new URL(route.request().url()).searchParams;
    state.requests.push(Object.fromEntries(query));
    return route.fulfill({ json: calendar(state, query) });
  });
  await page.route("**/api/bots/*/schedules/*", (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1));
    const row = state.schedules.find(({ scheduleId }) => scheduleId === id);
    if (!row) return route.fulfill({ status: 404, json: { error: { message: "missing" } } });
    return route.fulfill({ json: { scheduleId: id, ...row.detail } });
  });
  await page.route("**/api/bots/*/schedules/*/runs?*", (route) => {
    const url = new URL(route.request().url());
    const id = decodeURIComponent(url.pathname.split("/").at(-2));
    const row = state.schedules.find(({ scheduleId }) => scheduleId === id);
    state.runRequests.push(Object.fromEntries(url.searchParams));
    return route.fulfill({
      json: runPage(url.searchParams, occurrences(state, row, askedDays(url.searchParams)).runs),
    });
  });
  return state;
}

// The Bot list the server sends when a Bot is made or deleted.
export function publishBots(page, bots) {
  return page.evaluate(
    (rows) => window.__botListSource.emit("bot-list-snapshot", rows),
    workspaces(bots),
  );
}

export function scheduleCalendarChanged(page) {
  return page.evaluate(() =>
    window.__scheduleCalendarSource.emit("schedule-calendar-invalidated", {}));
}

function workspaces(bots) {
  const names = [...new Set(bots.map(({ workspace }) => workspace))];
  return names.map((name) => ({
    workspaceId: `workspace-${name}`,
    name,
    bots: bots.filter(({ workspace }) => workspace === name).map(({ botId, title }) => ({
      botId,
      taskId: `${botId}-task`,
      workspaceId: `workspace-${name}`,
      title,
      status: "idle",
      cwd: "data/workspaces/private",
      cwdPath: "data/workspaces/private",
      relativeCwd: "",
      worktree: null,
      createdMs: CALENDAR_NOW - DAY,
      updatedMs: CALENDAR_NOW,
      recencyMs: CALENDAR_NOW,
      unseen: false,
    })),
  }));
}

// The conversation of a Bot above, `<botId>-task`, without a message.
export function conversation(taskId) {
  const task = {
    botId: taskId.replace(/-task$/, ""),
    taskId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: BOTS.find(([botId]) => `${botId}-task` === taskId)[1],
    cwd: "data/workspaces/private",
    cwdPath: "data/workspaces/private",
    relativeCwd: "",
    worktree: null,
    createdMs: CALENDAR_NOW - DAY,
    updatedMs: CALENDAR_NOW,
    recencyMs: CALENDAR_NOW,
    unseen: false,
  };
  return {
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
}

function calendar(state, query) {
  const edges = askedDays(query);
  const botIds = new Set(state.bots.map(({ botId }) => botId));
  const rows = state.schedules.filter(({ botId }) =>
    query.get("botId") ? botId === query.get("botId") : botIds.has(botId));
  const found = rows.map((row) => ({ row, ...occurrences(state, row, edges) }));
  const runs = countByDay(edges, found.flatMap(({ row: { scheduleId }, runs }) =>
    runs.map(({ attemptedAt, result }) => ({ scheduleId, at: Date.parse(attemptedAt), result }))));
  const reservations = countByDay(edges, found.flatMap(({ row: { scheduleId }, ahead }) =>
    ahead.map((at) => ({ scheduleId, at }))));
  const used = new Set([...runs, ...reservations].flat().map(({ scheduleId }) => scheduleId));

  return {
    schedules: rows
      .filter(({ scheduleId }) => used.has(scheduleId))
      .map(({ scheduleId, botId, name }) => ({ scheduleId, botId, name })),
    days: runs.map((day, i) => ({ runs: day, reservations: reservations[i] })),
    botIds: [...new Set(rows.map(({ botId }) => botId))],
  };
}

// The runs and the times still ahead of one schedule, from a day before the
// first of these days to a day after the last, for a run requested on another.
function occurrences(state, row, edges) {
  const ahead = [];
  const runs = [];
  for (let day = edges[0] - DAY; day <= edges.at(-1) + DAY; day += DAY) {
    const date = new Date(day + 9 * 60 * 60 * 1000);
    const key = date.toISOString().slice(0, 10);
    const planned = Array.isArray(row.days)
      ? row.days.includes(WEEKDAYS[date.getUTCDay()])
      : row.days === key;
    if (!planned) continue;

    for (const time of row.times) {
      const local = `${key}T${time}`;
      const at = Date.parse(`${local}:00${ZONE}`);
      if (at >= state.now) {
        ahead.push(at);
        continue;
      }
      const run = state.runs[`${row.scheduleId}@${local}`];
      runs.push({
        runId: `${row.scheduleId}@${local}`,
        scheduledAt: utc(at),
        attemptedAt: run?.attemptedAt ? utc(Date.parse(`${run.attemptedAt}:00${ZONE}`)) : utc(at),
        result: run?.result ?? "accepted",
        reason: run?.reason ?? null,
      });
    }
  }
  return { ahead, runs };
}

function utc(at) {
  return new Date(at).toISOString().replace(".000Z", "Z");
}
