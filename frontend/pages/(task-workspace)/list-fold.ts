import {
  type StatusOf,
  type TaskStatusView,
  taskStatusView,
} from "./runtime-state.js";

// A folded header names the most pressing of these among its hidden rows.
const PRESSING_STATUSES: TaskStatusView["status"][] = [
  "waiting_for_approval",
  "waiting_on_user_input",
  "failed",
  "running",
  "background",
];

export function mostPressing<T extends StatusOf>(tasks: T[]) {
  let pressing: T | null = null;
  let rank = PRESSING_STATUSES.length;
  for (const task of tasks) {
    const status = taskStatusView(task)?.status;
    const taskRank = status ? PRESSING_STATUSES.indexOf(status) : -1;
    if (taskRank >= 0 && taskRank < rank) {
      pressing = task;
      rank = taskRank;
    }
  }
  return pressing;
}

// The groups folded in this browser. What cannot be read folds nothing.
export function foldedGroups(key: string) {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(key) ?? "[]",
    );
    return new Set(
      Array.isArray(stored)
        ? stored.filter((id): id is string => typeof id === "string")
        : [],
    );
  } catch {
    return new Set<string>();
  }
}

// Read again before each write, as every group writes the same list. A group
// that leaves the list keeps its entry, so it comes back as it was.
export function storeFold(key: string, groupId: string, folded: boolean) {
  const groups = foldedGroups(key);
  if (!groupId || groups.has(groupId) === folded) {
    return;
  }
  if (folded) {
    groups.add(groupId);
  } else {
    groups.delete(groupId);
  }
  try {
    window.localStorage.setItem(key, JSON.stringify([...groups]));
  } catch {
    // localStorage can be unavailable in private or restricted contexts.
  }
}
