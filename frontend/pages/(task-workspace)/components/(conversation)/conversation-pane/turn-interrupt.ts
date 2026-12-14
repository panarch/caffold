import type { Task } from "#app/api.js";
import {
  isTaskActivelyWorking,
  taskThreadStatusType,
} from "#app/pages/(task-workspace)/runtime-state.js";
import { taskIdOf } from "#app/pages/(task-workspace)/task-identity.js";

// Stop holds the Composer until its request answers or the server reports that
// work has ended. In awaitingReply another Stop can start. The superseded
// request can still return its cancelled prompts to the same open Task.
type Phase = "ready" | "stopping" | "awaitingReply";
type InterruptEvent = "stop" | "answered" | "workEnded" | "leave";

const TRANSITIONS: Record<Phase, Partial<Record<InterruptEvent, Phase>>> = {
  ready: { stop: "stopping", workEnded: "ready", leave: "ready" },
  stopping: { answered: "ready", workEnded: "awaitingReply", leave: "ready" },
  awaitingReply: { answered: "ready", stop: "stopping", leave: "ready" },
};

interface InterruptRequest {
  readonly threadId: string;
  readonly turnId: string | null;
}

interface InterruptState {
  phase: Phase;
  target?: InterruptRequest;
  error?: Error;
}

export class TurnInterrupt {
  private state: InterruptState = { phase: "ready" };
  private readonly unanswered = new Set<InterruptRequest>();

  get loading() {
    return this.state.phase === "stopping";
  }

  get error() {
    return this.state.error;
  }

  start(
    taskId: string,
    task: Task | null | undefined,
    continuationPending = false,
  ) {
    if (
      !taskId ||
      taskIdOf(task) !== taskId ||
      !(continuationPending || isTaskActivelyWorking(task))
    ) {
      return null;
    }
    const request: InterruptRequest = {
      threadId: taskId,
      turnId: task?.activeTurn?.id ?? null,
    };
    if (!this.transition("stop", request)) return null;
    this.unanswered.add(request);
    return request;
  }

  observe(task: Task | null | undefined, continuationPending = false) {
    const { target } = this.state;
    if (!target || !task || taskIdOf(task) !== target.threadId) return;
    // Working without a named turn is itself stoppable, e.g. a background agent.
    const status = taskThreadStatusType(task);
    if (
      (status === "idle" && !continuationPending) ||
      status === "systemError" ||
      (status === "active" &&
        target.turnId !== null &&
        task.activeTurn?.id !== target.turnId)
    ) {
      this.transition("workEnded", this.loading ? target : undefined);
    }
  }

  finish(
    request: InterruptRequest,
    error?: Error,
  ): "current" | "superseded" | null {
    if (!this.unanswered.delete(request)) return null;
    if (this.state.target !== request) return "superseded";
    if (this.loading && error) this.transition("answered", request, error);
    else this.transition("answered");
    return "current";
  }

  leave() {
    this.unanswered.clear();
    this.transition("leave");
  }

  private transition(
    event: InterruptEvent,
    target?: InterruptRequest,
    error?: Error,
  ) {
    const phase = TRANSITIONS[this.state.phase][event];
    if (!phase) return false;
    this.state = { phase, target, error };
    return true;
  }
}
