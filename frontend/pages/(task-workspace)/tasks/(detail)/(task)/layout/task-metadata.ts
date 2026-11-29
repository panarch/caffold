import type { Task, TaskDetail } from "#app/api.js";
import { taskDetailThreadId } from "#tasks/task-list-model.js";
import type { TaskStateMessage } from "../session.js";
import { sameDetailValue } from "./detail-value.js";

// Keep the current response for currentDetail() and open(). Each Task keeps
// its session revision across switches. TaskConversations owns the event list.
export class TaskMetadataState {
  private detail: TaskDetail | null = null;
  private readonly revisions = new Map<string, number>();

  get current(): Readonly<TaskDetail> | null {
    return this.detail;
  }

  revisionFor(threadId: string) {
    return this.revisions.get(threadId) ?? 0;
  }

  retainFor(threadId: string) {
    if (taskDetailThreadId(this.detail) !== threadId) this.clear();
  }

  clear() {
    this.detail = null;
  }

  // A history page or an older read can supply a missing detail. Only a
  // current read can replace an existing one and settle its loading or error.
  applyDetail(
    detail: TaskDetail,
    { revision = detail.revision, historyPage = false } = {},
  ) {
    const accepted =
      !historyPage && this.acceptRevision(taskDetailThreadId(detail), revision);
    if (accepted || !this.detail) {
      this.detail = { ...detail, task: this.retainTask(detail.task) };
    }
    return accepted;
  }

  applyState(message: TaskStateMessage) {
    const current = this.detail;
    if (
      !current ||
      taskDetailThreadId(current) !== message.threadId ||
      !message.task ||
      !this.acceptRevision(message.threadId, message.revision)
    ) {
      return false;
    }
    this.detail = {
      ...current,
      revision: message.revision,
      task: this.retainTask(message.task),
      workspaceAccess: message.workspaceAccess ?? current.workspaceAccess,
      provider: message.provider,
      permissionMode: message.permissionMode,
      model: message.model,
      reasoningEffort: message.reasoningEffort,
      speed: message.speed,
      context: message.context,
    };
    return true;
  }

  keepsReadableOnBootstrap(threadId: string, incoming?: TaskDetail | null) {
    return (
      !incoming?.task &&
      Boolean(this.detail?.task) &&
      taskDetailThreadId(this.detail) === threadId
    );
  }

  // Session revisions start again with the server. A lightweight bootstrap
  // can supply the new baseline before the next readable detail arrives.
  restartRevision(threadId: string, revision?: number) {
    this.revisions.delete(threadId);
    this.acceptRevision(threadId, revision);
  }

  private acceptRevision(threadId: string, revision: number | undefined) {
    const value = Number(revision);
    if (!threadId || !Number.isFinite(value) || value <= 0) return true;
    if (value < this.revisionFor(threadId)) return false;
    this.revisions.set(threadId, value);
    return true;
  }

  private retainTask(task: Task | null) {
    const current = this.detail?.task;
    return current && sameDetailValue(current, task) ? current : task;
  }
}
