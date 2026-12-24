import { requestJson, SLOW_LINK_TIMEOUT_MS } from "./request.js";
import type { TaskDetail, TaskThreadStatus } from "./task-detail.js";
import type { ActiveTask } from "./tasks.js";

export interface BotTaskList {
  botId: string;
  sections: { id: string; name: string; tasks: ActiveTask[] }[];
  unsectioned: ActiveTask[];
}

export interface Workspace {
  workspaceId: string;
  name: string;
  bots: ActiveBot[];
}

export type BotDestination =
  | { workspaceId: string; sourceBotId?: string }
  | { workspaceName: string };

export interface ActiveBot {
  workspaceId: string;
  botId: string;
  taskId: string;
  title: string;
  threadStatus: TaskThreadStatus;
  backgroundWork: boolean;
  unseen: boolean;
  lastCompletedMs: number | null;
  updatedMs: number;
}

export function getWorkspaces() {
  return requestJson<Workspace[]>(
    "/api/workspaces",
    {},
    { timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
}

export function getWorkspaceFilesRoot(id: string, signal: AbortSignal) {
  return requestJson<{ path: string }>(
    `${workspacePath(id)}/files-root`,
    {},
    { signal, timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
}

export function createBot(body: Record<string, unknown>) {
  return requestJson<{ workspaceId: string; detail: TaskDetail }>(
    "/api/bots",
    {},
    { method: "POST", body },
  );
}

export function reorderWorkspace(id: string, beforeWorkspaceId: string | null) {
  return requestJson<null>(
    `${workspacePath(id)}/reorder`,
    {},
    { method: "POST", body: { beforeWorkspaceId } },
  );
}

export function renameWorkspace(id: string, name: string) {
  return requestJson<null>(
    workspacePath(id),
    {},
    { method: "PATCH", body: { name } },
  );
}

export function deleteWorkspace(id: string) {
  return requestJson<null>(workspacePath(id), {}, { method: "DELETE" });
}

export interface MovePreview {
  workspaceId: string;
  schedules: [string, string][];
}

export function previewBotMove(bot: string) {
  return requestJson<MovePreview>(membership(bot), {});
}

export function moveBot(
  bot: string,
  workspaceId: string,
  preview: MovePreview,
) {
  return requestJson<null>(
    membership(bot),
    {},
    { method: "POST", body: { workspaceId, preview } },
  );
}

export function reorderBot(id: string, beforeBotId: string | null) {
  return requestJson<null>(
    `/api/bots/${encodeURIComponent(id)}/reorder`,
    {},
    { method: "POST", body: { beforeBotId } },
  );
}

export function deleteBot(id: string) {
  return requestJson<null>(
    `/api/bots/${encodeURIComponent(id)}`,
    {},
    { method: "DELETE" },
  );
}

function workspacePath(id: string) {
  return `/api/workspaces/${encodeURIComponent(id)}`;
}

function membership(bot: string) {
  return `/api/bots/${encodeURIComponent(bot)}/workspace`;
}

export type ScheduleWeekday = "MO" | "TU" | "WE" | "TH" | "FR" | "SA" | "SU";

export interface ScheduleRecurrence {
  frequency: "minutely" | "hourly" | "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  times?: string[];
  weekStart?: ScheduleWeekday;
  weekdays?: { day: ScheduleWeekday; ordinal?: number | null }[];
  months?: number[];
  monthDays?: number[];
  yearDays?: number[];
  weekNumbers?: number[];
  setPositions?: number[];
  hours?: number[];
  minutes?: number[];
  count?: number;
  until?: string;
}

export interface BotSchedule {
  scheduleId: string;
  name: string;
  startLocal: string;
  timeZone: string;
  recurrence: ScheduleRecurrence | null;
}

export interface ScheduleDetail extends BotSchedule {
  prompt: string;
  active: boolean;
  nextRunAt: string | null;
  issueId: string | null;
  dtstart: string;
  rrule?: string;
  previousScheduleId: string | null;
  nextScheduleId: string | null;
}

export async function getSchedule(
  bot: string,
  id: string,
  signal: AbortSignal,
) {
  const detail = await requestJson<ScheduleDetail>(
    `/api/bots/${encodeURIComponent(bot)}/schedules/${encodeURIComponent(id)}`,
    {},
    { signal, timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );

  if (detail.scheduleId !== id) throw new Error("Unexpected schedule");
  return detail;
}

export interface BotScheduleList {
  workspaceId: string;
  schedules: (BotSchedule & {
    botId: string;
    botName: string;
    nextRunAt: string;
    issueId?: string | null;
  })[];
}

export interface ScheduleRun {
  runId: string;
  scheduledAt: string;
  attemptedAt: string;
  result: "accepted" | "rejected" | "unconfirmed";
  reason: string | null;
}

// What one schedule still has ahead of it in one day.
export interface DayReservations {
  scheduleId: string;
  firstAt: string;
  lastAt: string;
  count: number;
}

// What one schedule did in one day.
export interface DayRuns extends DayReservations {
  rejected: number;
  unconfirmed: number;
}

// The same days as asked for, each with the schedules that have something.
export interface ScheduleDays {
  schedules: { scheduleId: string; botId: string; name: string }[];
  days: { runs: DayRuns[]; reservations?: DayReservations[] }[];
}

// The Bots with any schedule come along, ended ones included, whichever days
// are asked for.
export interface ScheduleCalendar extends ScheduleDays {
  botIds: string[];
}

// Where each day starts, then the end of the last one. Only this device knows
// its time zone.
function dayEdges(days: Date[]) {
  return days.map((day) => day.toISOString()).join(",");
}

// Every Bot without a `botId`.
export function getScheduleCalendar(
  { days, botId }: { days: Date[]; botId?: string },
  signal: AbortSignal,
) {
  return requestJson<ScheduleCalendar>(
    "/api/schedule-calendar",
    { days: dayEdges(days), botId },
    { signal, timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
}

export function getRunHistory(
  botId: string,
  days: Date[],
  signal: AbortSignal,
) {
  return requestJson<ScheduleDays & { earlierAt: string | null }>(
    `/api/bots/${encodeURIComponent(botId)}/schedule-runs`,
    { days: dayEdges(days) },
    { signal, timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
}

// Those not accepted, then the rest, each from the latest.
export function getScheduleRuns(
  {
    botId,
    scheduleId,
    days,
    limit,
  }: { botId: string; scheduleId: string; days: Date[]; limit: number },
  signal: AbortSignal,
) {
  return requestJson<{ runs: ScheduleRun[]; more: boolean }>(
    `/api/bots/${encodeURIComponent(botId)}/schedules/${encodeURIComponent(scheduleId)}/runs`,
    { days: dayEdges(days), limit },
    { signal, timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
}

export interface BoardBox {
  parentBoxId: string | null;
  boxId: string;
  name: string;
  color: string;
  position: number;
  path: string;
}

export interface BoardLabelSection {
  sectionId: string;
  name: string;
  position: number;
}

export interface BoardLabel {
  labelId: string;
  name: string;
  color: string;
  position: number;
  sectionId: string | null;
}

export interface BoardList {
  parentBoxId: string | null;
  listId: string;
  name: string;
  color: string;
  position: number;
  path: string;
  row: number;
  column: number;
  rowSpan: number;
  joinLeft: boolean;
}

export interface IssueRef {
  listId: string | null;
  listPosition: number | null;
  boxId: string | null;
  issueId: string;
  title: string;
  closedAt: string | null;
  path: string;
}

export interface BoardIssue extends IssueRef {
  row: number | null;
  column: number | null;
  labelIds: string[];
  taskId: string | null;
  botId: string | null;
}

export interface BoardEdge {
  sourceNodeId: string;
  targetNodeId: string;
}

export type BoardTask =
  | (Pick<
      ActiveTask,
      | "taskId"
      | "title"
      | "threadStatus"
      | "backgroundWork"
      | "unseen"
      | "worktree"
    > & { archived: false; recovery: boolean })
  | { taskId: string; title: string; archived: true };

export interface BotBoard {
  boxes: BoardBox[];
  lists: BoardList[];
  workspaceId: string;
  issues: BoardIssue[];
  edges: BoardEdge[];
  labels: BoardLabel[];
  labelSections: BoardLabelSection[];
  tasks: BoardTask[];
}

export interface IssueDetail extends BotBoard {
  issues: (BoardIssue & { description: string })[];
  neighbors: IssueRef[];
}

export interface ClosedIssue extends IssueRef {
  labels: BoardLabel[];
}

export function getIssue(workspaceId: string, id: string, signal: AbortSignal) {
  return requestJson<IssueDetail>(
    issueEndpoint(workspaceId, id),
    {},
    { signal, timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
}

export function deleteIssue(workspaceId: string, id: string) {
  return requestJson<null>(
    issueEndpoint(workspaceId, id),
    {},
    { method: "DELETE" },
  );
}

export function getClosedIssues(
  workspaceId: string,
  cursor: string | null,
  signal: AbortSignal,
) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return requestJson<{ issues: ClosedIssue[]; nextCursor: string | null }>(
    `${workspacePath(workspaceId)}/closed-issues${query}`,
    {},
    { signal, timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
}

function issueEndpoint(workspaceId: string, id: string) {
  return `${workspacePath(workspaceId)}/issues/${encodeURIComponent(id)}`;
}
