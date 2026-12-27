import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import type { ActiveTaskRecovery } from "#app/api.js";
import { directionalValue, message } from "#app/localization.js";
import {
  type TaskOperationsPresentation,
  taskStoreOperationsPresentation,
} from "#app/pages/(task-workspace)/task-store-status.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./row.locale.js";
import "#app/pages/(task-workspace)/components/(conversation)/conversation-status-chip.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  taskStatusView,
  taskThreadStatusType,
} from "#app/pages/(task-workspace)/runtime-state.js";
import { formatRelativeAgePresentation } from "#app/pages/(task-workspace)/task-format.js";
import { taskIdOf } from "#app/pages/(task-workspace)/task-identity.js";
import { unseenCompleteMark } from "#app/pages/(task-workspace)/unseen-complete.js";
import { scopedStyle } from "#app/scoped-style.js";
import type { ListedTask } from "#tasks/task-list-model.js";

import clippedName from "#app/pages/(task-workspace)/component-styles/clipped-name.css.js";
import unseenComplete from "#app/pages/(task-workspace)/component-styles/unseen-complete.css.js";
import styles from "./row.css.js";

export const ACTIVE_TASK_ROW_INTENT_EVENT = "caffold:active-task-row-intent";

// What a row shows, as its Section hands it over.
export interface TaskRowSnapshot {
  task: ListedTask | null;
  selectedTaskId: string;
  taskOperations: TaskOperationsPresentation;
  // The list is reordering Tasks, and this row can move.
  reorderMode: boolean;
  reorderable: boolean;
  // A move is being saved.
  pending: boolean;
}

export type TaskRowIntent =
  | { type: "select-task" | "select-task-recovery"; taskId: string }
  | { type: "move"; taskId: string; direction: "up" | "down" }
  | {
      type: "drag-start" | "drag-move" | "drag-end";
      taskId: string;
      clientY: number;
    }
  | { type: "drag-cancel"; taskId: string };

const POINTER_DRAG_THRESHOLD_PX = 5;

interface PointerGesture {
  pointerId: number;
  handle: HTMLButtonElement;
  startX: number;
  startY: number;
  dragging: boolean;
}

/**
 * One Task in an Active list Section: a button that opens it, or, while the
 * list reorders Tasks, its title beside a handle to move it by.
 *
 * Its Section hands it the Task and the list's mode and moves it with
 * `moveBefore()`, which keeps a gesture in progress, focus, and a spinner
 * going. What the person does with it leaves as `ACTIVE_TASK_ROW_INTENT_EVENT`.
 */
@customElement("caffold-active-task-row")
export class CaffoldActiveTaskRow extends CaffoldElement {
  static override styles = [
    scopedStyle(unseenComplete, ".task-unseen-complete"),
    scopedStyle(clippedName, ".task-row-title"),
    styles,
  ];

  private snapshot: TaskRowSnapshot = {
    task: null,
    selectedTaskId: "",
    taskOperations: taskStoreOperationsPresentation(null),
    reorderMode: false,
    reorderable: false,
    pending: false,
  };
  private pointerGesture: PointerGesture | null = null;

  private readonly hints = new ActionHints(this);
  private readonly handle = new DrawnRef<HTMLButtonElement>(this);

  // A captured pointer's events reach the handle and rise to this element,
  // which follows the gesture from there.
  constructor() {
    super();
    this.addEventListener("pointermove", (event) =>
      this.handlePointerMove(event),
    );
    this.addEventListener("pointerup", (event) => this.handlePointerUp(event));
    this.addEventListener("pointercancel", (event) =>
      this.handlePointerCancel(event),
    );
    this.addEventListener("lostpointercapture", (event) =>
      this.handlePointerCancel(event),
    );
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.cancelPointerGesture({ announce: false });
  }

  // A move within the list stays connected.
  connectedMoveCallback() {}

  setSnapshot(snapshot: TaskRowSnapshot) {
    this.snapshot = snapshot;
    if (snapshot.pending) {
      this.cancelPointerGesture({ announce: false });
    }
    this.requestUpdate();
    this.performUpdate();
  }

  focusHandle() {
    this.handle.value?.focus();
  }

  containsReorderFocus(element: Element | null) {
    return Boolean(element && this.handle.value?.contains(element));
  }

  setDropPosition(position: "before" | "after" | "" = "") {
    this.toggleAttribute("data-task-drop-before", position === "before");
    this.toggleAttribute("data-task-drop-after", position === "after");
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  override render() {
    const { task, selectedTaskId, taskOperations, pending } = this.snapshot;
    if (!task) {
      return nothing;
    }
    const taskId = taskIdOf(task);
    const status = taskStatusView(task)?.status ?? taskThreadStatusType(task);
    const selected = taskId === selectedTaskId ? "true" : nothing;
    const busy = status === "running" ? "true" : nothing;

    if (this.snapshot.reorderMode && this.snapshot.reorderable) {
      const label = message(copy.reorderTitleUseUpAndDownArrowKeysMove, {
        title: directionalValue(task.title),
      });
      return html`<div
        class="task-row task-row-reorder-mode"
        data-task-id=${taskId}
        data-task-status=${status}
        title=${task.title}
        aria-current=${selected}
        aria-busy=${busy}
      >
        <bdi class="task-row-title">${task.title}</bdi>
        <span class="task-row-indicators task-row-reorder-slot"><button
          ${drawn(this.handle)}
          ${this.hints.reorderHandle({
            id: `task:${taskId}:reorder`,
            label,
            action: ACTION_HINT_ACTION.REORDER_HANDLE_FOCUS,
          })}
          type="button"
          class="task-reorder-handle"
          aria-label=${label}
          title=${label}
          ?disabled=${pending}
          @keydown=${this.handleHandleKeydown}
          @pointerdown=${this.handlePointerDown}
        >${inlineIcon(
          "Grip",
          message(copy.reorder),
          "task-reorder-handle-icon",
        )}</button></span>
      </div>`;
    }

    const recovery = "recovery" in task ? recoveryCopy(task) : "";
    const action = recovery ? "open-task-recovery" : "open-task";
    const blocked = taskOperations.blocked;
    const title = blocked
      ? taskOperations.title
      : recovery
        ? `${task.title} — ${recovery}`
        : task.title;

    return html`<button
      ${this.hints.button({
        id: `task:${taskId}`,
        label: recovery
          ? message(copy.openTaskRecoveryTitle, {
              title: directionalValue(task.title),
            })
          : message(copy.openTaskTitle, {
              title: directionalValue(task.title),
            }),
        action: recovery
          ? ACTION_HINT_ACTION.TASK_OPEN_RECOVERY
          : ACTION_HINT_ACTION.TASK_OPEN,
        when: !this.snapshot.reorderMode,
      })}
      type="button"
      class="task-row"
      data-active-task-row-action=${action}
      data-task-id=${taskId}
      data-task-status=${status}
      data-task-recovery-reason=${
        "recovery" in task ? task.recovery.reason : nothing
      }
      title=${title}
      aria-current=${selected}
      aria-busy=${busy}
      ?disabled=${blocked}
      @click=${this.handleOpen}
    >
      <bdi class="task-row-title">${task.title}</bdi>
      <span class="task-row-indicators">${
        task.worktree === true
          ? html`<span class="task-row-worktree">${inlineIcon(
              "GitBranch",
              message(copy.linkedWorktree),
              "task-row-worktree-icon",
            )}</span>`
          : nothing
      }${this.rowMeta(task, recovery)}</span>
    </button>`;
  }

  // The one thing a row says beside its title: why it needs recovering, what
  // the agent is doing, that it finished unseen, or when it last finished.
  private rowMeta(task: ListedTask, recovery: string) {
    const taskId = taskIdOf(task);
    if (recovery) {
      const icon = inlineIcon(
        "TriangleAlert",
        recovery,
        "task-row-recovery-icon",
      );
      return html`<span class="task-row-recovery-status" title=${recovery}
        >${icon}</span
      >`;
    }
    if (taskStatusView(task)) {
      return html`<caffold-conversation-status-chip
        class="task-row-meta"
        .task=${task}
        staggered
      ></caffold-conversation-status-chip>`;
    }
    if (task.unseen && taskId !== this.snapshot.selectedTaskId) {
      return unseenCompleteMark(taskId, "task-row-meta");
    }
    const ms = task.lastCompletedMs ?? task.recencyMs ?? task.updatedMs;
    const date = new Date(ms);
    const age = formatRelativeAgePresentation(ms);
    return html`<time
      class="task-row-meta task-row-time"
      dir="ltr"
      datetime=${Number.isNaN(date.getTime()) ? "" : date.toISOString()}
      aria-label=${age.label}
    >${age.text}</time>`;
  }

  private handleOpen(event: Event) {
    event.stopPropagation();
    const task = this.snapshot.task;
    const taskId = taskIdOf(task);
    if (!task || !taskId) {
      return;
    }
    this.emitIntent({
      type: "recovery" in task ? "select-task-recovery" : "select-task",
      taskId,
    });
  }

  private handleHandleKeydown(event: KeyboardEvent) {
    const direction =
      event.key === "ArrowUp"
        ? "up"
        : event.key === "ArrowDown"
          ? "down"
          : null;
    if (!direction || this.handle.value?.disabled) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.emitIntent({
      type: "move",
      taskId: taskIdOf(this.snapshot.task),
      direction,
    });
  }

  private handlePointerDown(event: PointerEvent) {
    const handle = this.handle.value;
    if (
      !handle ||
      handle.disabled ||
      event.button !== 0 ||
      event.isPrimary === false
    ) {
      return;
    }
    handle.focus({ preventScroll: true });
    this.pointerGesture = {
      pointerId: event.pointerId,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
    };
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      this.pointerGesture = null;
    }
  }

  private handlePointerMove(event: PointerEvent) {
    const gesture = this.pointerGesture;
    if (gesture?.pointerId !== event.pointerId) {
      return;
    }
    const taskId = taskIdOf(this.snapshot.task);
    if (!gesture.dragging) {
      const distance = Math.hypot(
        event.clientX - gesture.startX,
        event.clientY - gesture.startY,
      );
      if (distance < POINTER_DRAG_THRESHOLD_PX) {
        return;
      }
      gesture.dragging = true;
      this.toggleAttribute("data-dragging", true);
      this.emitIntent({
        type: "drag-start",
        taskId,
        clientY: event.clientY,
      });
    }
    event.preventDefault();
    this.emitIntent({
      type: "drag-move",
      taskId,
      clientY: event.clientY,
    });
  }

  private handlePointerUp(event: PointerEvent) {
    const gesture = this.pointerGesture;
    if (gesture?.pointerId !== event.pointerId) {
      return;
    }
    const dragging = gesture.dragging;
    this.finishPointerGesture();
    if (dragging) {
      event.preventDefault();
      this.emitIntent({
        type: "drag-end",
        taskId: taskIdOf(this.snapshot.task),
        clientY: event.clientY,
      });
    }
  }

  private handlePointerCancel(event: PointerEvent) {
    if (this.pointerGesture?.pointerId === event.pointerId) {
      this.cancelPointerGesture();
    }
  }

  private cancelPointerGesture({ announce = true } = {}) {
    const dragging = Boolean(this.pointerGesture?.dragging);
    this.finishPointerGesture();
    if (dragging && announce) {
      this.emitIntent({
        type: "drag-cancel",
        taskId: taskIdOf(this.snapshot.task),
      });
    }
  }

  private finishPointerGesture() {
    const gesture = this.pointerGesture;
    this.pointerGesture = null;
    this.removeAttribute("data-dragging");
    if (!gesture) {
      return;
    }
    try {
      if (gesture.handle.hasPointerCapture(gesture.pointerId)) {
        gesture.handle.releasePointerCapture(gesture.pointerId);
      }
    } catch {
      // The browser may already have released the capture.
    }
  }

  private emitIntent(detail: TaskRowIntent) {
    this.dispatchEvent(
      new CustomEvent<TaskRowIntent>(ACTIVE_TASK_ROW_INTENT_EVENT, {
        bubbles: true,
        detail,
      }),
    );
  }
}

function recoveryCopy(task: ActiveTaskRecovery) {
  return (
    {
      codexArchived: message(copy.archivedInCodex),
      threadMissing: message(copy.threadUnavailable),
      temporarilyUnavailable: message(copy.temporarilyUnavailable),
      sectionPlacementPending: message(copy.sectionPlacementPending),
    }[task.recovery.reason] ?? message(copy.recoveryRequired)
  );
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-active-task-row": CaffoldActiveTaskRow;
  }

  interface HTMLElementEventMap {
    [ACTIVE_TASK_ROW_INTENT_EVENT]: CustomEvent<TaskRowIntent>;
  }
}
