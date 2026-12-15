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
