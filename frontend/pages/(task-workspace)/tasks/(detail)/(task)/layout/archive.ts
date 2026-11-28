import type { TaskResponseError } from "#app/api.js";
import type { ForceArchiveConfirmation } from "../components/force-archive-dialog.js";

// Only an archive refusal can offer a worktree for confirmation. Both kinds
// of request wait for their own response. Leaving the Task retires that
// request even if the same Task is opened again before the response arrives.
type Phase = "idle" | "forceOffered" | "archiving";
type ArchiveEvent =
  | "archive"
  | "confirm"
  | "succeed"
  | "offerForce"
  | "fail"
  | "leave";

const TRANSITIONS: Record<Phase, Partial<Record<ArchiveEvent, Phase>>> = {
  idle: { archive: "archiving", leave: "idle" },
  forceOffered: { archive: "archiving", confirm: "archiving", leave: "idle" },
  archiving: {
    succeed: "idle",
    offerForce: "forceOffered",
    fail: "idle",
    leave: "idle",
  },
};

interface ArchiveRequest {
  readonly threadId: string;
  readonly expectedWorktreeId: string | null;
}

interface ArchiveContext {
  request?: ArchiveRequest;
  error?: TaskResponseError;
  target?: Readonly<ForceArchiveConfirmation & { path: string }>;
}

export class TaskArchive {
  private state: ArchiveContext & { phase: Phase } = { phase: "idle" };

  get loading() {
    return this.state.phase === "archiving";
  }

  get snapshot() {
    return {
      loading: this.loading,
      error: this.state.error ?? null,
      forceOffered: Boolean(this.state.target),
    };
  }

  targetFor(threadId: string) {
    const { phase, target } = this.state;
    return phase === "forceOffered" && target?.threadId === threadId
      ? target
      : null;
  }

  start(threadId: string, confirmation?: ForceArchiveConfirmation) {
    if (!threadId) return null;
    const { target, error } = this.state;
    if (
      confirmation &&
      (confirmation.threadId !== threadId ||
        target?.threadId !== threadId ||
        confirmation.worktreeId !== target.worktreeId)
    ) {
      return null;
    }
    const request: ArchiveRequest = {
      threadId,
      expectedWorktreeId: confirmation?.worktreeId ?? null,
    };
    const started = confirmation
      ? this.transition("confirm", { request, error, target })
      : this.transition("archive", { request });
    return started ? request : null;
  }

  succeed(request: ArchiveRequest) {
    return this.state.request === request && this.transition("succeed");
  }

  refuse(request: ArchiveRequest, error: TaskResponseError) {
    if (this.state.request !== request) return null;
    const actions = error.allowedActions;
    const force = Array.isArray(actions) && actions.includes("forceArchive");
    if (force && typeof error.worktreeId === "string" && error.worktreeId) {
      this.transition("offerForce", {
        error,
        target: {
          threadId: request.threadId,
          worktreeId: error.worktreeId,
          path: error.worktreePath ?? "",
        },
      });
    } else {
      this.transition("fail", { error });
    }
    return Array.isArray(actions) && !force ? "detail" : "inline";
  }

  leave() {
    this.transition("leave");
  }

  private transition(event: ArchiveEvent, context: ArchiveContext = {}) {
    const phase = TRANSITIONS[this.state.phase][event];
    if (!phase) return false;
    this.state = { ...context, phase };
    return true;
  }
}
