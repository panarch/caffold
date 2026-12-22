import { localizedError } from "#app/localization.js";
import { copy } from "./response-error.locale.js";

export function responseError(payload: unknown, status: number) {
  const reported = (payload as { error?: { code?: string } } | null)?.error;
  const error = taskResponseError(
    reported,
    localizedError(copy.requestFailedWithHTTPStatus, { status }),
  );
  error.code = reported?.code ?? "request_failed";
  error.status = status;
  return error;
}

// An error from a reported Task failure: an error as it is, or the API's error
// body with what it says the Task still allows.
export function taskResponseError(
  value: unknown,
  fallback?: Error | string,
): TaskResponseError {
  if (value instanceof Error) return value;
  const body = (value && typeof value === "object" ? value : {}) as Record<
    string,
    unknown
  >;
  const detail =
    body.message ??
    (typeof value === "string" ? value : fallback) ??
    localizedError(copy.taskDetailsAreTemporarilyUnavailable);
  const error: TaskResponseError =
    detail instanceof Error ? detail : new Error(String(detail));

  for (const key of [
    "code",
    "allowedActions",
    "worktreeId",
    "worktreePath",
    "worktreeMissing",
    "createdTaskId",
  ]) {
    if (body[key] !== undefined) {
      (error as unknown as Record<string, unknown>)[key] = body[key];
    }
  }
  return error;
}

// A Task request's failure as the API reports it. A Task whose worktree is
// broken also says what may still be done with it and which worktree that is.
export interface TaskResponseError extends Error {
  code?: string;
  status?: number;
  allowedActions?: string[];
  worktreeId?: string;
  worktreePath?: string;
  worktreeMissing?: boolean;
  createdTaskId?: string;
}

// Why the Task a request named is not there to answer it. A deleted Task
// leaves no record, so it reads as one Caffold cannot find.
export const TASK_ABSENCE = Object.freeze({
  ARCHIVED: "archived",
  NOT_FOUND: "not-found",
});

export type TaskAbsence = (typeof TASK_ABSENCE)[keyof typeof TASK_ABSENCE];

// The absence a failed Task request or a refused Task channel reports, or null
// for any other failure.
export function taskAbsence(error: unknown): TaskAbsence | null {
  switch ((error as { code?: unknown } | null)?.code) {
    case "task_archived":
      return TASK_ABSENCE.ARCHIVED;
    case "task_not_found":
      return TASK_ABSENCE.NOT_FOUND;
    default:
      return null;
  }
}

// A Restore refused because the Task is active already, restored elsewhere.
export function taskAlreadyActive(error: unknown) {
  return (error as { code?: unknown } | null)?.code === "task_not_archived";
}

export const INCOMPLETE_TASK_ARCHIVE_CODE =
  "managed_worktree_archive_incomplete";
