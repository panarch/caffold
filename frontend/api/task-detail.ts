import { confirmSession, deviceFetch } from "#app/device-session.js";
import { directionalValue, localizedError } from "#app/localization.js";
import { reportOriginReachable } from "../origin-reachability.js";
import { requestJson, SLOW_LINK_TIMEOUT_MS } from "./request.js";
import { responseError, type TaskResponseError } from "./response-error.js";
import { copy } from "./task-detail.locale.js";

// Large command output belongs to the open dialog, not every Task update.
export async function getCommandOutput(
  taskId: string,
  itemId: string,
  signal: AbortSignal,
) {
  const response = await deviceFetch(
    `/api/tasks/${encodeURIComponent(taskId)}/commands/${encodeURIComponent(itemId)}/output`,
    { signal, cache: "no-store" },
  );
  reportOriginReachable();
  if (!response.ok) throw new Error(response.statusText);
  return response.text();
}

export async function getTask(
  taskId: string,
  cursor: string | null = null,
  { signal }: { signal?: AbortSignal } = {},
) {
  return requestJson<TaskDetail>(
    `/api/tasks/${encodeURIComponent(taskId)}`,
    { cursor },
    { signal },
  );
}

export async function markTaskSeen(taskId: string) {
  return requestJson<Task>(
    `/api/tasks/${encodeURIComponent(taskId)}/seen`,
    {},
    {
      method: "PUT",
    },
  );
}

// A Task's current plan as the server reads it from the Task's folder; the
// Current Plan checks its shape.
export async function getCurrentPlan(path = "", signal?: AbortSignal) {
  return requestJson(
    "/api/current-plan",
    { path },
    {
      signal,
      timeoutMs: SLOW_LINK_TIMEOUT_MS,
    },
  );
}

// A Task with its conversation, as the Task API and the Task's stream report
// it: the Task, a page of its items and the extent they cover, the
// publication revision they carry, and what its next turn runs under.
export interface TaskDetail {
  browserPrepared?: boolean;
  previewCount?: number;
  worktreeContinuation?:
    | { status: "pending" }
    | { status: "failed"; message: string }
    | null;
  workspaceAccess?: {
    mode: "readWrite" | "readOnly" | "unavailable";
    reason?: string;
    ownerTaskId?: string;
  } | null;
  taskId?: string;
  task: Task | null;
  events?: TaskEvent[];
  fileLinks?: TaskFileLink[];
  revision?: number;
  eventRevision?: number;
  eventResetRevision?: number;
  eventEpoch?: string | null;
  eventsRange?: TaskEventsRange | null;
  eventsPage?: { nextCursor?: string | null } | null;
  historyLoading?: boolean;
  syncState?: string;
  provider?: string;
  model?: string;
  reasoningEffort?: string;
  speed?: string;
  permissionMode?: string;
  context?: TaskContextUsage | null;
  commands?: AgentCommand[];
}

// A Task as the Task API reports it, as far as TypeScript callers read it.
export interface Task {
  botId?: string;
  taskId: string;
  conversationAvailable: boolean;
  title: string;
  threadStatus: TaskThreadStatus;
  // Whether the agent says work it sent to the background is still running.
  backgroundWork: boolean;
  backgroundBlocksArchive?: boolean;
  activeTurn: { id: string; startedAtMs: number | null } | null;
  cwd: string;
  cwdPath: string | null;
  relativeCwd: string;
  worktree: TaskWorktree | null;
  createdMs: number;
  updatedMs: number;
  recencyMs: number | null;
  lastCompletedMs: number | null;
  unseen: boolean;
  /** A Claude Task's config directory, absent for Claude's default. */
  claudeConfigDir?: string;
}

// What the agent is doing for a Task. An active Task with no flags is working.
export type TaskThreadStatus =
  | { type: "notLoaded" | "idle" | "systemError" }
  | {
      type: "active";
      activeFlags: Array<"waitingOnApproval" | "waitingOnUserInput">;
    };

// The worktree a Task runs in, when it runs in one.
export interface TaskWorktree {
  rootPath: string;
  repositoryRootPath: string;
  branch: string | null;
  headSha: string;
  relativeCwd: string;
  linked: boolean;
}

// How much of the model's context the conversation takes up now, and how
// much the model holds.
export interface TaskContextUsage {
  usedTokens: number;
  windowTokens: number;
}

// A command the agent runs itself from a prompt that starts with `/`, in the
// agent's words.
export interface AgentCommand {
  name: string;
  description: string;
  argumentHint: string | null;
}

// The extent of a conversation a Task detail answers for. An open end reaches
// that end of the conversation.
export interface TaskEventsRange {
  from?: TaskEventPosition | null;
  to?: TaskEventPosition | null;
}

// One conversation item as a Task's detail and its stream deliver it. The
// backend gives its identity, its place in the conversation, and the time it
// was observed; `payload` carries what each kind of item says. The Task screen
// adds `fileLinks` to a message whose file references resolved.
export interface TaskEvent {
  // Identity updates have a display position but never belong to a history range.
  scope?: "history" | "identity";
  id: string;
  taskId: string;
  type: string;
  summary: string;
  payload: TaskEventPayload | null;
  position: { anchorMs: number; index: number };
  observedMs: number | null;
  // The DOM row this browser created when it sent the prompt.
  promptRowId?: string;
  fileLinks?: ConversationFileLink[];
}

// The message's Markdown target and the destination its screen can show.
export interface ConversationFileLink {
  target: string;
  href: string;
}

// Where an item sits in its conversation: its turn's anchor and its place in
// that turn.
export interface TaskEventPosition {
  anchorMs: number;
  index: number;
}

export interface TaskEventPayload {
  itemId?: string;
  turnId?: string | null;
  origin?: { type: "user" | "backgroundTask" | "unknown" };
  taskId?: string;
  // A prompt this browser sent that the agent's history does not hold yet.
  optimistic?: boolean;
  submissionState?: string;
  status?: string;
  text?: string;
  prompt?: string;
  phase?: string;
  summary?: string[];
  content?: Array<string | TaskMessageContent>;
  suggestedPrompts?: Array<{ label?: string; prompt?: string } | null>;
  upload?: { lines?: TaskUploadLine[] } | null;
  name?: string;
  available?: boolean;
  paths?: string[];
  command?: string;
  cwd?: string;
  output?: string;
  outputTruncated?: boolean;
  exitCode?: number | null;
  durationMs?: number | null;
  // How long a wait was asked to last and, once it ends, how long it did.
  requestedMs?: number;
  waitedMs?: number | null;
  approvalId?: string;
  targetItemId?: string | null;
  title?: string;
  reason?: string;
  decisions?: string[];
  networkEndpoint?: string;
  grantRoot?: string;
  environment?: string;
  permissions?: Array<{
    label?: string;
    value?: string;
    verbatim?: boolean;
  } | null>;
  tool?: ApprovalTool | null;
  reviewed?: ApprovalReview | null;
  // A tool call's MCP server, when the agent reports one apart from its name,
  // what it was given, what came back, and the image file it looked at.
  server?: string | null;
  input?: unknown;
  result?: TaskToolResultPart[];
  imagePath?: string | null;
  sentByAgent?: SentByAgent;
}

// A prompt Caffold delivered on an agent's behalf: what the block above the
// message said, and the block as the receiving agent read it.
export type SentByAgent =
  | {
      type: "voice-call";
      kind: "prepare" | "cancel" | "end" | "delegate" | "approvals";
      callId: string;
      header: string;
    }
  | {
      type: "schedule-prompt";
      scheduleId: string;
      name: string;
      scheduledAt: string;
      attemptedAt: string;
      timeZone: string;
      header: string;
    }
  | {
      type: "task-turn-event";
      taskId: string;
      title: string;
      taskPath: string;
      kind: "completed" | "failed";
      header: string;
    }
  | ({
      type: "task-prompt";
      requestId: string;
      replyTo?: string;
      header: string;
    } & ({ fromTaskId: string } | { fromBotId: string }))
  | ({
      type: "browser-secret-result";
      requestId: string;
      status: "applied" | "expired" | "failed" | "incomplete";
      header: string;
    } & ({ fromTaskId: string } | { fromBotId: string }))
  | { type: "worktree-continuation"; instruction: string; header: string };

// One piece of what a tool returned, in the order the agent reported it.
// Binary content keeps only the kind it was.
export type TaskToolResultPart =
  | { type: "text"; text: string }
  | { type: "json"; value: unknown }
  | { type: "binary"; mediaType: string | null };

export interface TaskMessageContent {
  type?: string;
  text?: string;
  url?: string;
  path?: string;
  name?: string;
}

export interface TaskUploadLine {
  path: string;
  done?: boolean;
}

export interface ApprovalReview {
  provider: "Jev" | "OpenAI";
  concern: number;
  allows: boolean;
}

export interface ApprovalTool {
  serverName?: string;
  appName?: string;
  description?: string;
  arguments?: Array<{ name: string; label: string; value: unknown }>;
}

// A file reference in an agent's message and the file it resolved to in the
// Task.
export interface TaskFileLink {
  target: string;
  taskRelativePath: string;
  line?: number;
  // The item it was found in, as a Task detail lists its links.
  eventId?: string;
}

export interface TaskSettingChange {
  field: keyof TaskSettings;
  value: string;
}

export interface TaskSettings {
  model?: string;
  effort?: string;
  speed: string;
  permissionMode?: string;
}

export function updateTaskSettings(
  taskId: string,
  body: {
    bot?: { botId: string; workspaceId: string };
    change: TaskSettingChange;
  },
) {
  const { change, ...target } = body;
  return requestJson<{ revision: number; settings: TaskSettings }>(
    `/api/tasks/${encodeURIComponent(taskId)}/settings`,
    {},
    {
      method: "PATCH",
      body: { ...target, change: { [change.field]: change.value } },
    },
  );
}

// A prompt for a Task's agent. The answer names the user message it became,
// says whether it steered the running turn instead of starting one, and gives
// the session revision that recorded it, null when none did.
export async function sendTaskPrompt(
  taskId: string,
  prompt: string,
  options: Record<string, unknown> = {},
  imagePaths: string[] = [],
) {
  return requestJson<{
    taskId: string;
    turnId: string;
    userMessageId: string;
    steered: boolean;
    queued?: boolean;
    revision: number | null;
  }>(
    `/api/tasks/${encodeURIComponent(taskId)}/prompts`,
    {},
    {
      method: "POST",
      body: { prompt, imagePaths, ...options },
    },
  );
}

// One file a prompt carries, into that send's upload folder. XMLHttpRequest
// rather than fetch, because only it reports how much of a request body has
// gone out.
export function uploadTaskFile(
  taskId: string,
  folder: string,
  name: string,
  file: Blob,
  {
    onProgress,
    signal,
    workspaceId,
  }: {
    onProgress?: (loaded: number) => void;
    signal?: AbortSignal;
    workspaceId?: string;
  } = {},
) {
  return new Promise<unknown>((resolve, reject) => {
    if (signal?.aborted) {
      reject(uploadCancelled());
      return;
    }

    const request = new XMLHttpRequest();
    const cancel = () => request.abort();

    const settle = (finish: () => void) => {
      signal?.removeEventListener("abort", cancel);
      finish();
    };

    request.open(
      "PUT",
      `/api/tasks/${encodeURIComponent(taskId)}/uploads/${encodeURIComponent(folder)}/${encodeURIComponent(name)}`,
    );
    request.setRequestHeader("x-caffold", "1");
    request.setRequestHeader("content-type", "application/octet-stream");
    if (workspaceId)
      request.setRequestHeader("x-caffold-workspace", workspaceId);

    request.upload.addEventListener("progress", (event) => {
      onProgress?.(event.loaded);
    });
    request.addEventListener("load", () =>
      settle(() => {
        reportOriginReachable();
        if (request.status === 401) void confirmSession();
        const payload = parseJson(request.responseText);
        if (request.status >= 200 && request.status < 300) {
          resolve(payload);
        } else {
          reject(responseError(payload, request.status));
        }
      }),
    );
    request.addEventListener("error", () =>
      settle(() => {
        reject(
          Object.assign(
            localizedError(copy.couldNotReachCaffoldUploadName, {
              name: directionalValue(name),
            }),
            {
              code: "upload_unreachable",
              status: 0,
            },
          ),
        );
      }),
    );
    request.addEventListener("abort", () =>
      settle(() => reject(uploadCancelled())),
    );

    signal?.addEventListener("abort", cancel, { once: true });
    request.send(file);
  });
}

export async function discardTaskUploads(
  taskId: string,
  folder: string,
  workspaceId?: string,
) {
  return requestJson(
    `/api/tasks/${encodeURIComponent(taskId)}/uploads/${encodeURIComponent(folder)}`,
    { workspaceId },
    { method: "DELETE", expectJson: false },
  );
}

// Stops the running turn. The prompts the stop cancelled before the agent
// took them in come back to be sent again.
export async function interruptTask(
  taskId: string,
  target: { expectedTurnId?: string; queuedTurnId?: string } = {},
) {
  return requestJson<
    TaskDetail & { cancelledPrompts: Array<{ prompt: string }> }
  >(`/api/tasks/${encodeURIComponent(taskId)}/interrupt`, target, {
    method: "POST",
  });
}

export async function resolveTaskApproval(
  taskId: string,
  approvalId: string,
  decision: string,
) {
  return requestJson<TaskDetail>(
    `/api/tasks/${encodeURIComponent(taskId)}/approvals/${encodeURIComponent(approvalId)}`,
    {},
    {
      method: "POST",
      body: { decision },
    },
  );
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function uploadCancelled() {
  const error: TaskResponseError = localizedError(copy.uploadWasCancelled);
  error.name = "AbortError";
  error.code = "upload_cancelled";
  error.status = 0;
  return error;
}
