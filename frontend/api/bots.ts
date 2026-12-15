import { requestJson, SLOW_LINK_TIMEOUT_MS } from "./request.js";
import type { TaskDetail, TaskThreadStatus } from "./task-detail.js";
import type { ActiveTask } from "./tasks.js";

export interface BotTaskList {
  botId: string;
  sections: { id: string; name: string; tasks: ActiveTask[] }[];
  unsectioned: ActiveTask[];
}

export interface ActiveBot {
  botId: string;
  taskId: string;
  title: string;
  threadStatus: TaskThreadStatus;
  backgroundWork: boolean;
  unseen: boolean;
  lastCompletedMs: number | null;
  updatedMs: number;
}

export function getBots() {
  return requestJson<ActiveBot[]>(
    "/api/bots",
    {},
    { timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
}

export function getBotFilesRoot(id: string, signal: AbortSignal) {
  return requestJson<{ path: string }>(
    `/api/bots/${encodeURIComponent(id)}/files-root`,
    {},
    { signal, timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
}

export function createBot(body: Record<string, unknown>) {
  return requestJson<{ detail: TaskDetail }>(
    "/api/bots",
    {},
    { method: "POST", body },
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
  prompt: string;
  startLocal: string;
  timeZone: string;
  recurrence: ScheduleRecurrence | null;
}

export interface BotScheduleList {
  botId: string;
  schedules: (BotSchedule & { nextRunAt: string })[];
}

export interface ScheduleRun {
  runId: string;
  schedule: BotSchedule;
  scheduledAt: string;
  attemptedAt: string;
  result: "accepted" | "rejected" | "unconfirmed";
  reason: string | null;
}

export function getScheduleRuns(
  id: string,
  cursor: string | null,
  signal: AbortSignal,
) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return requestJson<{ runs: ScheduleRun[]; nextCursor: string | null }>(
    `/api/bots/${encodeURIComponent(id)}/schedule-runs${query}`,
    {},
    { signal, timeoutMs: SLOW_LINK_TIMEOUT_MS },
  );
}
