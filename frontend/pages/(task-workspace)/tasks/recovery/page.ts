import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import {
  type ActiveTask,
  type ActiveTaskRecovery,
  type ActiveTaskTopPlacement,
  type ArchivedTask,
  archiveRecoveryTask,
  recheckRecoveryTask,
  removeRecoveryTask,
  restoreRecoveryTask,
  restoreTask,
  type TaskAbsence,
  taskAbsence,
  taskAlreadyActive,
} from "#app/api.js";
import { localizedError, message as translate } from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy as localeCopy } from "./page.locale.js";
import "#components/loading-text.js";
import "../components/task-absence.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import type {
  CaffoldTaskAbsence,
  TaskAbsenceIntent,
} from "../components/task-absence.js";
import { taskThreadId } from "../task-list-model.js";

import secondaryButton from "#app/component-styles/secondary-button.css.js";
import actionIcon from "#tasks/component-styles/action-icon.css.js";
import styles from "./page.css.js";

const REMOVAL_WARNING = localeCopy.codexThreadCouldNotBeFoundCaffoldWillRemove;
const PENDING_LABELS: Record<string, string> = {
  get restore() {
    return translate(localeCopy.restoringTask);
  },
  get archive() {
    return translate(localeCopy.movingTaskArchived);
  },
  get remove() {
    return translate(localeCopy.removingTaskFromCaffold);
  },
  get recheck() {
    return translate(localeCopy.checkingTaskState);
  },
};

type RecoveryAction =
  | "restore"
  | "restore-archived"
  | "archive"
  | "remove"
  | "recheck";

// What the recovery screen tells the Tasks screen: the Task was checked
// again, or it is resolved and has a new place.
export type TaskRecoveryIntent =
  | { type: "rechecked"; recovery: ActiveTaskRecovery }
  | {
      type: "resolved";
      resolution: "restored";
      task: ActiveTask;
      activeTopPlacement: ActiveTaskTopPlacement;
    }
  | { type: "resolved"; resolution: "archived"; task: ArchivedTask }
  | { type: "resolved"; resolution: "removed"; threadId: string };

/**
 * A listed Task Caffold cannot open as it is: why, and what can be done with
 * it, each action answered by the server.
 *
 * It draws at once wherever its state changes, since it hands the notice it
 * draws what to show right after drawing it.
 */
@customElement("caffold-task-recovery")
export class CaffoldTaskRecovery extends CaffoldElement {
  static override styles = [
    scopedStyle(secondaryButton, ".task-secondary-button"),
    scopedStyle(actionIcon, ".task-action-icon"),
    styles,
  ];

  private recovery: ActiveTaskRecovery | null = null;
  // Why the Task is no longer one to recover here: archived elsewhere, or
  // not found at all, as an action's answer said.
  private absence: TaskAbsence | null = null;
  private pendingAction: RecoveryAction | "" = "";
  private actionError: Error | null = null;
  private confirmingRemoval = false;
  private readonly iconsReady = () => this.requestUpdate();
  private readonly body = new DrawnRef<HTMLDivElement>(this);
  private readonly notice = new DrawnRef<CaffoldTaskAbsence>(this);
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.body.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
  }

  prepare(recovery: ActiveTaskRecovery | null | undefined) {
    this.recovery = recovery ?? null;
    this.absence = null;
    this.pendingAction = "";
    this.actionError = null;
    this.confirmingRemoval = false;
    this.draw();
  }

  updateRecovery(recovery: ActiveTaskRecovery | null | undefined) {
    const previous = this.recovery;
    this.recovery = recovery ?? null;
    if (sameRecoveryPresentation(previous, this.recovery)) {
      return;
    }
    this.absence = null;
    this.pendingAction = "";
    this.actionError = null;
    this.confirmingRemoval = false;
    this.draw();
  }

  deactivate() {
    this.pendingAction = "";
    this.actionError = null;
    this.confirmingRemoval = false;
  }

  actionHintScope({
    scopeId = "task-recovery",
    clipRoots = [],
    ...pull
  }: ActionHintPull = {}) {
    const threadId = taskThreadId(this.recovery);
    const own = this.hints.scope({
      ...pull,
      clipRoots,
      scopeId: `${scopeId}:${threadId}`,
    });
    const notice = this.notice.value;
    return notice
      ? notice.actionHintScope({
          scopeId: `${scopeId}:${threadId}:absence`,
          clipRoots: [this, ...clipRoots],
        })
      : own;
  }

  scrollSurfaceScope({
    scopeId = "task-recovery",
    label = translate(localeCopy.taskRecovery),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({
      ...pull,
      label,
      scopeId: `${scopeId}:${taskThreadId(this.recovery)}`,
    });
  }

  override render() {
    const recovery = this.recovery;
    if (recovery && this.absence) {
      return html`<caffold-task-absence
        ${drawn(this.notice)}
        @caffold:task-absence-intent=${this.absenceIntent}
      ></caffold-task-absence>`;
    }
    if (!recovery) {
      return html`
        <section class="task-recovery-view" aria-label=${translate(localeCopy.taskRecovery)}>
          <header class="task-recovery-header">
            <h2>${translate(localeCopy.taskRecovery)}</h2>
          </header>
          <div class="task-recovery-body">
            <p class="task-recovery-loading"><caffold-loading-text
              >${translate(localeCopy.checkingRecoveryState)}</caffold-loading-text
            ></p>
          </div>
        </section>
      `;
    }
    const copy = recoveryCopy(
      recovery.recovery?.reason ?? "temporarilyUnavailable",
    );
    const actions = new Set<string>(recovery.recovery?.actions ?? ["recheck"]);
    const busy = Boolean(this.pendingAction);
    const pendingLabel = PENDING_LABELS[this.pendingAction] ?? "";
    const controls = this.confirmingRemoval
      ? html`<div class="task-recovery-removal-confirmation" role="alert">
          <strong>${translate(localeCopy.removeTaskFromCaffold)}</strong>
          <p>${translate(REMOVAL_WARNING)}</p>
          <div class="task-recovery-confirmation-actions">
            <button
              ${this.hints.button({
                id: "cancel-remove",
                label: translate(localeCopy.cancel),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              class="task-secondary-button"
              data-task-recovery-action="cancel-remove"
              ?disabled=${busy}
              @click=${this.takeAction}
            >${translate(localeCopy.cancel)}</button>
            <button
              ${this.hints.button({
                id: "confirm-remove",
                label: translate(localeCopy.removeTask),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              class="task-secondary-button task-recovery-remove-button"
              data-task-recovery-action="confirm-remove"
              ?disabled=${busy}
              @click=${this.takeAction}
            >${translate(localeCopy.removeTask)}</button>
          </div>
        </div>`
      : html`<div class="task-recovery-action-row">
          <div class="task-recovery-resolution-actions">
            ${
              actions.has("restoreToActive")
                ? html`<button
                    ${this.hints.button({
                      id: "restore",
                      label: translate(localeCopy.restoreActive),
                      action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                    })}
                    type="button"
                    class="task-secondary-button"
                    data-task-recovery-action="restore"
                    ?disabled=${busy}
                    @click=${this.takeAction}
                  >
                    ${recoveryActionIcon(
                      "restore",
                      "ArchiveRestore",
                      translate(localeCopy.restoreActive),
                    )}
                    <span>${translate(localeCopy.restoreActive)}</span>
                  </button>`
                : nothing
            }
            ${
              actions.has("moveToArchived")
                ? html`<button
                    ${this.hints.button({
                      id: "archive",
                      label: translate(localeCopy.moveArchived),
                      action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                    })}
                    type="button"
                    class="task-secondary-button"
                    data-task-recovery-action="archive"
                    ?disabled=${busy}
                    @click=${this.takeAction}
                  >
                    ${recoveryActionIcon("archive", translate(localeCopy.archive), translate(localeCopy.moveArchived))}
                    <span>${translate(localeCopy.moveArchived)}</span>
                  </button>`
                : nothing
            }
            ${
              actions.has("removeFromCaffold")
                ? html`<button
                    ${this.hints.button({
                      id: "remove",
                      label: translate(localeCopy.removeFromCaffold),
                      action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                    })}
                    type="button"
                    class="task-secondary-button task-recovery-remove-button"
                    data-task-recovery-action="remove"
                    ?disabled=${busy}
                    @click=${this.takeAction}
                  >
                    ${recoveryActionIcon("remove", "Trash2", translate(localeCopy.removeFromCaffold))}
                    <span>${translate(localeCopy.removeFromCaffold)}</span>
                  </button>`
                : nothing
            }
          </div>
          ${
            actions.has("recheck")
              ? html`<button
                  ${this.hints.button({
                    id: "recheck",
                    label: translate(localeCopy.recheck),
                    action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                  })}
                  type="button"
                  class="task-recovery-recheck-button"
                  data-task-recovery-action="recheck"
                  ?disabled=${busy}
                  @click=${this.takeAction}
                >
                  ${recoveryActionIcon("recheck", "RefreshCw", translate(localeCopy.recheckTask))}
                  <span>${translate(localeCopy.recheck)}</span>
                </button>`
              : nothing
          }
        </div>`;
    return html`
      <section
        class="task-recovery-view"
        aria-labelledby="task-recovery-task-title"
      >
        <header class="task-recovery-header">
          <h2 id="task-recovery-task-title">${
            recovery.title ?? translate(localeCopy.unavailableTask)
          }</h2>
        </header>
        <div
          ${drawn(this.body)}
          ${this.surfaces.surface({
            id: "scroll",
            clipRoots: () => [this, this.body.value],
          })}
          class="task-recovery-body"
        >
          <div class="task-recovery-content">
            <div class="task-recovery-heading">
              <span
                class="task-recovery-icon-slot"
                data-task-recovery-icon="warning"
              >${inlineIcon(
                "TriangleAlert",
                translate(localeCopy.taskRecovery),
                "task-recovery-icon",
              )}</span>
              <h3>${copy.title}</h3>
            </div>
            <div class="task-recovery-description">${copy.messages.map(
              (message) => html`<p>${message}</p>`,
            )}</div>
            ${controls}
            <div class="task-recovery-feedback" aria-live="polite">
              ${
                pendingLabel
                  ? html`<p class="task-recovery-progress" role="status">${
                      pendingLabel
                    }</p>`
                  : nothing
              }
              ${
                this.actionError
                  ? html`<p class="task-recovery-error" role="alert">${
                      this.actionError.message
                    }</p>`
                  : nothing
              }
            </div>
            <div class="task-recovery-thread">
              <span>${translate(localeCopy.thread)}</span>
              <code>${taskThreadId(recovery)}</code>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  private takeAction(event: Event) {
    if (this.pendingAction) {
      return;
    }
    const type = (event.currentTarget as HTMLButtonElement).dataset
      .taskRecoveryAction;
    if (type === "recheck") {
      void this.recheck();
    } else if (type === "restore") {
      void this.restore();
    } else if (type === "archive") {
      void this.archive();
    } else if (type === "remove") {
      this.confirmingRemoval = true;
      this.actionError = null;
      this.draw();
    } else if (type === "cancel-remove") {
      this.confirmingRemoval = false;
      this.draw();
    } else if (type === "confirm-remove") {
      void this.removeTask();
    }
  }

  private absenceIntent(event: CustomEvent<TaskAbsenceIntent>) {
    event.stopPropagation();
    if (event.detail?.type === "restore") {
      void this.restoreArchived();
    }
  }

  private dispatchIntent(intent: TaskRecoveryIntent) {
    this.dispatchEvent(
      new CustomEvent<TaskRecoveryIntent>("caffold:task-recovery-intent", {
        bubbles: true,
        composed: true,
        detail: intent,
      }),
    );
  }

  private async restore() {
    const threadId = taskThreadId(this.recovery);
    if (!threadId) {
      return;
    }
    await this.runAction("restore", async () => {
      const response = await restoreRecoveryTask(threadId);
      if (!response?.task || !response?.activeTopPlacement) {
        throw localizedError(localeCopy.recoveredTaskResponseIncomplete);
      }
      this.dispatchIntent({
        type: "resolved",
        resolution: "restored",
        task: response.task,
        activeTopPlacement: response.activeTopPlacement,
      });
    });
  }

  // Restore from the notice of a Task archived elsewhere. One restored
  // elsewhere meanwhile is back to the recovery it needed.
  private async restoreArchived() {
    const threadId = taskThreadId(this.recovery);
    if (!threadId || this.pendingAction) {
      return;
    }
    await this.runAction("restore-archived", async () => {
      const response = await restoreTask(threadId);
      if (!response?.task || !response?.activeTopPlacement) {
        throw localizedError(localeCopy.restoredTaskResponseIncomplete);
      }
      this.dispatchIntent({
        type: "resolved",
        resolution: "restored",
        task: response.task,
        activeTopPlacement: response.activeTopPlacement,
      });
    });
  }

  private async recheck() {
    const threadId = taskThreadId(this.recovery);
    if (!threadId) {
      return;
    }
    await this.runAction("recheck", async () => {
      const recovery = await recheckRecoveryTask(threadId);
      if (!recovery?.recovery) {
        throw localizedError(
          localeCopy.recheckedTaskResponseMissingRecoveryState,
        );
      }
      this.dispatchIntent({ type: "rechecked", recovery });
    });
  }

  private async archive() {
    const threadId = taskThreadId(this.recovery);
    if (!threadId) {
      return;
    }
    await this.runAction("archive", async () => {
      const task = await archiveRecoveryTask(threadId);
      if (!task) {
        throw localizedError(localeCopy.archivedTaskResponseMissingTask);
      }
      this.dispatchIntent({ type: "resolved", resolution: "archived", task });
    });
  }

  private async removeTask() {
    const threadId = taskThreadId(this.recovery);
    if (!threadId) {
      return;
    }
    await this.runAction("remove", async () => {
      await removeRecoveryTask(threadId);
      this.dispatchIntent({
        type: "resolved",
        resolution: "removed",
        threadId,
      });
    });
  }

  private async runAction(
    action: RecoveryAction,
    callback: () => Promise<void>,
  ) {
    this.pendingAction = action;
    this.actionError = null;
    this.draw();
    try {
      await callback();
    } catch (error) {
      const absence = taskAbsence(error);
      if (absence) {
        this.absence = absence;
      } else if (action === "restore-archived" && taskAlreadyActive(error)) {
        this.absence = null;
      } else {
        this.actionError =
          error instanceof Error ? error : new Error(`${error}`);
      }
    } finally {
      this.pendingAction = "";
      this.draw();
    }
  }

  // The notice of an absent Task is told what to show once it is drawn.
  private draw() {
    this.requestUpdate();
    this.performUpdate();
    const absence = this.absence;
    if (absence) {
      this.notice.value?.setSnapshot({
        absence,
        title: this.recovery?.title,
        restoring: this.pendingAction === "restore-archived",
        error: this.actionError,
      });
    }
  }
}

function recoveryActionIcon(key: string, name: string, label: string) {
  return html`<span
    class="task-recovery-action-icon-slot"
    data-task-recovery-icon=${key}
  >${inlineIcon(name, label, "task-action-icon")}</span>`;
}

function sameRecoveryPresentation(
  left: ActiveTaskRecovery | null,
  right: ActiveTaskRecovery | null,
) {
  const leftActions = left?.recovery?.actions ?? [];
  const rightActions = right?.recovery?.actions ?? [];
  return (
    taskThreadId(left) === taskThreadId(right) &&
    left?.title === right?.title &&
    left?.recovery?.reason === right?.recovery?.reason &&
    leftActions.length === rightActions.length &&
    leftActions.every((action, index) => action === rightActions[index])
  );
}

function recoveryCopy(reason: string) {
  return (
    {
      codexArchived: {
        title: translate(localeCopy.archivedInCodex),
        messages: [
          translate(localeCopy.taskStillActiveInCaffold),
          translate(localeCopy.restoreItOrMoveItArchivedHereAsWell),
        ],
      },
      threadMissing: {
        title: translate(localeCopy.threadUnavailable),
        messages: [
          translate(localeCopy.caffoldStillHasTask),
          translate(localeCopy.codexThreadCouldNotBeFound),
        ],
      },
      sectionPlacementPending: {
        title: translate(localeCopy.sectionPlacementPending),
        messages: [
          translate(localeCopy.taskRemainsAvailable),
          translate(localeCopy.caffoldWillRetrySectionPlacement),
        ],
      },
      temporarilyUnavailable: {
        title: translate(localeCopy.recoveryTemporarilyUnavailable),
        messages: [
          translate(localeCopy.caffoldCouldNotConfirmTaskSCurrentCodexState),
          translate(localeCopy.recheckWhenCodexAvailable),
        ],
      },
    }[reason] ?? {
      title: translate(localeCopy.recoveryRequired),
      messages: [
        translate(localeCopy.taskRemainsVisible),
        translate(localeCopy.caffoldWillKeepTryingReconcileCodexState),
      ],
    }
  );
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-recovery": CaffoldTaskRecovery;
  }

  interface HTMLElementEventMap {
    "caffold:task-recovery-intent": CustomEvent<TaskRecoveryIntent>;
  }
}
