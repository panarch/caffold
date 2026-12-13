import { requestJson, SLOW_LINK_TIMEOUT_MS } from "./request.js";
import type {
  TaskDetail,
  TaskThreadStatus,
  TaskWorktree,
} from "./task-detail.js";

export async function getTasks() {
  return requestJson<{
    pinned: ActivePinnedTask[];
    sections: ActiveTaskSection[];
    unsectioned: ActiveTaskRecovery[];
  }>("/api/tasks", {}, { timeoutMs: SLOW_LINK_TIMEOUT_MS });
}

export interface ActiveTaskSection {
  id: string;
  name: string;
  repository: boolean;
  directory?: SectionDirectoryObservation;
  composerSettings: ActiveTaskComposerSettings | null;
  tasks: ActiveTask[];
}

// A Task as the Active list shows it. `worktree` says whether it runs in a
// worktree Caffold made for it.
export interface ActiveTask {
  threadId: string;
  title: string;
  threadStatus: TaskThreadStatus;
  backgroundWork: boolean;
  unseen: boolean;
  lastCompletedMs: number | null;
  recencyMs: number | null;
  updatedMs: number;
  worktree: boolean;
}

// A pinned Task, and the Section the list names it by.
export interface ActivePinnedTask {
  sectionId: string;
  task: ActiveTask;
}

// A listed Task that cannot sit in a Section until the person recovers it.
export interface ActiveTaskRecovery extends ActiveTask {
  recovery: {
    reason:
      | "sectionPlacementPending"
      | "codexArchived"
      | "threadMissing"
      | "temporarilyUnavailable";
    actions: Array<
      "recheck" | "restoreToActive" | "moveToArchived" | "removeFromCaffold"
    >;
  };
}

// What a Section's Tasks last ran under, and which agent ran them.
export interface ActiveTaskComposerSettings {
  provider: string;
  model: string | null;
  effort: string | null;
  speed: string;
  permissionMode?: string;
}

export async function getArchivedTasks(cursor: string | null = null) {
  return requestJson<{ tasks: ArchivedTask[]; nextCursor: string | null }>(
    "/api/tasks/archived",
    {
      ...(cursor ? { cursor } : {}),
    },
  );
}

// The Archived listing can name the original repository after its worktree
// directory is removed. Archive completion responses leave it null.
export interface ArchivedTask {
  threadId: string;
  conversationAvailable: boolean;
  title: string;
  cwd: string;
  cwdPath: string | null;
  relativeCwd: string;
  worktree: TaskWorktree | null;
  createdMs: number;
  updatedMs: number;
  recencyMs: number | null;
  lastCompletedMs: number | null;
  repositoryPath: string | null;
}

export async function getTaskReference(taskId: string, signal?: AbortSignal) {
  return requestJson<TaskReference>(
    `/api/tasks/${encodeURIComponent(taskId)}/reference`,
    {},
    { signal },
  );
}

// A Task another record names by ID, as it stands now. Only an active Task
// has a page to open, and a Task deleted since then keeps only its ID.
export type TaskReference =
  | {
      threadId: string;
      state: "active" | "archived";
      botId?: string;
      displayName: string;
    }
  | { threadId: string; state: "deleted" };

export async function reorderTask(taskId: string, beforeTaskId: string | null) {
  return requestJson(
    `/api/tasks/${encodeURIComponent(taskId)}/reorder`,
    {},
    {
      method: "POST",
      body: { beforeThreadId: beforeTaskId ?? null },
    },
  );
}

export async function reorderSection(
  sectionId: string,
  beforeSectionId: string | null,
) {
  return requestJson(
    `/api/tasks/sections/${encodeURIComponent(sectionId)}/reorder`,
    {},
    {
      method: "POST",
      body: { beforeSectionId: beforeSectionId ?? null },
    },
  );
}

export async function pinTask(taskId: string) {
  return requestJson<TaskPinChange>(
    `/api/tasks/${encodeURIComponent(taskId)}/pin`,
    {},
    { method: "POST" },
  );
}

export async function unpinTask(taskId: string) {
  return requestJson<TaskPinChange>(
    `/api/tasks/${encodeURIComponent(taskId)}/unpin`,
    {},
    { method: "POST" },
  );
}

// What a pin or unpin request did.
export interface TaskPinChange {
  threadId: string;
  pinned: boolean;
  changed: boolean;
}

export async function createTask(task: Record<string, unknown>) {
  return requestJson<CreatedTask>(
    "/api/tasks",
    {},
    {
      method: "POST",
      body: task,
    },
  );
}

// A new Task that starts from this one's conversation in `cwd`, a directory
// below the server root as a new Task's is.
export async function forkTask(taskId: string, { cwd }: { cwd: string }) {
  return requestJson<CreatedTask>(
    `/api/tasks/${encodeURIComponent(taskId)}/fork`,
    {},
    {
      method: "POST",
      body: { cwd },
    },
  );
}

export async function handoffTask(
  taskId: string,
  options: {
    provider?: string;
    model?: string;
    effort?: string;
    speed?: string;
    permissionMode?: string;
  },
) {
  return requestJson<CreatedTask & { prompt: string }>(
    `/api/tasks/${encodeURIComponent(taskId)}/handoff`,
    {},
    { method: "POST", body: options },
  );
}

export async function previewTaskForkSource(
  source: { provider: string; sourceId: string },
  signal?: AbortSignal,
) {
  return requestJson<TaskForkSourcePreview>(
    "/api/task-forks/preview",
    {},
    {
      method: "POST",
      body: source,
      signal,
    },
  );
}

// An agent's conversation a new Task can start from: its name and summary,
// its status, the project it ran in, when it was last active, and its recent
// messages.
export interface TaskForkSourcePreview {
  provider: string;
  sourceId: string;
  displayName: string;
  summary: string | null;
  status: TaskThreadStatus;
  backgroundWork: boolean;
  canFork: boolean;
  cwd: string | null;
  lastActivityMs: number | null;
  recentHistory: Array<{ role: string; text: string }>;
}

// A new Task in a Section that starts from another conversation of an agent.
export async function createTaskFork(fork: {
  provider: string;
  sourceId: string;
  sectionId: string;
}) {
  return requestJson<CreatedTask>(
    "/api/task-forks",
    {},
    {
      method: "POST",
      body: fork,
    },
  );
}

// A Task just made: its detail, the Active list's listing of it, and where it
// goes at the top of that list.
export interface CreatedTask {
  detail: TaskDetail;
  activeTask: ActiveTask;
  activeTopPlacement: ActiveTaskTopPlacement;
}

// Where a Task newly at the top of the Active list goes.
export interface ActiveTaskTopPlacement {
  section: { id: string; name: string; repository: boolean };
  beforeSectionId: string | null;
  beforeThreadId?: string;
}

export async function archiveTask(taskId: string) {
  return requestJson<ArchivedTask>(
    `/api/tasks/${encodeURIComponent(taskId)}/archive`,
    {},
    {
      method: "POST",
    },
  );
}

export async function forceArchiveTask(
  taskId: string,
  expectedWorktreeId: string,
) {
  return requestJson<ArchivedTask>(
    `/api/tasks/${encodeURIComponent(taskId)}/archive/force`,
    {},
    {
      method: "POST",
      body: { expectedWorktreeId },
    },
  );
}

export async function restoreTask(taskId: string) {
  return requestJson<{
    task: ActiveTask;
    activeTopPlacement: ActiveTaskTopPlacement;
  }>(
    `/api/tasks/${encodeURIComponent(taskId)}/restore`,
    {},
    {
      method: "POST",
    },
  );
}

// What a Task that needs recovery can do: go back to Active, be checked
// again, move to Archived, or leave Caffold.
export async function restoreRecoveryTask(taskId: string) {
  return requestJson<{
    task: ActiveTask;
    activeTopPlacement: ActiveTaskTopPlacement;
  }>(
    `/api/tasks/${encodeURIComponent(taskId)}/recovery/restore`,
    {},
    { method: "POST" },
  );
}

export async function recheckRecoveryTask(taskId: string) {
  return requestJson<ActiveTaskRecovery>(
    `/api/tasks/${encodeURIComponent(taskId)}/recovery/recheck`,
    {},
    { method: "POST" },
  );
}

export async function archiveRecoveryTask(taskId: string) {
  return requestJson<ArchivedTask>(
    `/api/tasks/${encodeURIComponent(taskId)}/recovery/archive`,
    {},
    { method: "POST" },
  );
}

export async function removeRecoveryTask(taskId: string) {
  return requestJson(
    `/api/tasks/${encodeURIComponent(taskId)}/recovery/remove`,
    {},
    { method: "POST" },
  );
}

// A Task whose worktree is broken is deleted only with the worktree its
// diagnosis named.
export async function deleteTask(
  taskId: string,
  confirmation: {
    confirmBrokenWorktreeDeletion: boolean;
    expectedWorktreeId: string;
  } | null = null,
) {
  return requestJson(
    `/api/tasks/${encodeURIComponent(taskId)}`,
    {},
    {
      method: "DELETE",
      ...(confirmation ? { body: confirmation } : {}),
    },
  );
}

export function getSectionDirectory(sectionId: string) {
  return requestJson<SectionDirectory>(
    `/api/tasks/sections/${encodeURIComponent(sectionId)}/directory`,
  );
}

export function reconnectSectionFolder(
  sectionId: string,
  request: { expectedPath: string; path: string },
) {
  return requestJson<SectionDirectory>(
    `/api/tasks/sections/${encodeURIComponent(sectionId)}/reconnect`,
    {},
    // This accepted operation may relocate many native conversations. The
    // server bounds each provider call; a browser read timeout would hide its
    // final result while that work keeps running.
    { method: "POST", body: request },
  );
}

export interface SectionDirectory {
  sectionId: string;
  path: string;
  directory: SectionDirectoryObservation;
  browsePath: string;
  reconnectUnavailableReason: string | null;
}

export interface SectionDirectoryObservation {
  status: "available" | "missing" | "unavailable" | "notDirectory";
  message: string | null;
}
