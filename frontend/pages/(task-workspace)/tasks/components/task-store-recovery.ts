import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import {
  INITIAL_TASK_STORE_STATUS_SNAPSHOT,
  TASK_STORE_RETRY_REQUEST_EVENT,
  type TaskStoreStatusSnapshot,
} from "#app/pages/(task-workspace)/task-store-status.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./task-store-recovery.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./task-store-recovery.css.js";

const PREPARING_MESSAGE =
  copy.caffoldPreparingLocalTaskNavigatorBeforeTasksStart;
const FAILED_MESSAGE = copy.caffoldCouldNotFinishPreparingLocalTaskNavigator;
const PREPARING_INSTRUCTION =
  copy.finishesAutomaticallyWhenLocalUpgradeSucceeds;
const FAILED_INSTRUCTION =
  copy.retryUpgradeExistingTaskDatabaseRemainsUnchangedUntilIt;

/**
 * What the Tasks screen shows instead of Tasks while the Task store is being
 * upgraded, or after its upgrade failed and can be retried.
 */
@customElement("caffold-task-store-recovery")
export class CaffoldTaskStoreRecovery extends CaffoldElement {
  @state()
  private accessor snapshot: TaskStoreStatusSnapshot =
    INITIAL_TASK_STORE_STATUS_SNAPSHOT;

  static override styles = [
    scopedStyle(buttonStyle, ".task-store-recovery-retry"),
    scopedStyle(actionIcon, ".task-store-recovery-retry-icon"),
    styles,
  ];

  private readonly surface = new DrawnRef<HTMLElement>(this);
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.surface.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);

  setSnapshot(snapshot: TaskStoreStatusSnapshot | null | undefined) {
    const next = snapshot ?? INITIAL_TASK_STORE_STATUS_SNAPSHOT;
    if (this.snapshot === next) {
      return;
    }
    this.snapshot = next;
  }

  actionHintScope({
    scopeId = "task-store-recovery",
    ...pull
  }: ActionHintPull = {}) {
    return this.hints.scope({ ...pull, scopeId });
  }

  scrollSurfaceScope({
    scopeId = "task-store-recovery",
    label = message(copy.taskSetup),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  override render() {
    const readiness = this.snapshot.readiness;
    const failed = readiness?.state === "failed";
    const diagnostic = readiness?.diagnosticMessage ?? "";
    const retry = failed
      ? message(copy.retryTaskSetup)
      : message(copy.preparing);

    return html`
      <section
        ${drawn(this.surface)}
        ${this.surfaces.surface({
          id: "scroll",
          clipRoots: () => [this, this.surface.value],
        })}
        class="task-store-recovery-surface"
        aria-labelledby="task-store-recovery-title"
      >
        <div
          class="task-store-recovery-card"
          data-task-store-state=${readiness?.state ?? ""}
        >
          <p class="task-store-recovery-eyebrow">${message(copy.taskSetup)}</p>
          <h2 id="task-store-recovery-title" data-task-store-title>${
            failed
              ? message(copy.taskDataUpgradeFailed)
              : message(copy.preparingTasks)
          }</h2>
          <p data-task-store-message role="status">${
            failed ? message(FAILED_MESSAGE) : message(PREPARING_MESSAGE)
          }</p>
          <p class="task-store-recovery-instruction">${
            failed
              ? message(FAILED_INSTRUCTION)
              : message(PREPARING_INSTRUCTION)
          }</p>
          <div class="task-store-recovery-actions">
            <button
              ${this.hints.button({
                id: "retry",
                label: retry,
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              class="task-store-recovery-retry"
              type="button"
              data-task-store-recovery-action="retry"
              ?disabled=${!this.snapshot.retryAvailable}
              @click=${this.requestRetry}
            >${inlineIcon("RefreshCw", "", "task-store-recovery-retry-icon")}${retry}</button>
          </div>
          <p class="task-store-recovery-diagnostic" ?hidden=${!diagnostic}>${
            diagnostic
          }</p>
        </div>
      </section>
    `;
  }

  private requestRetry() {
    this.dispatchEvent(
      new CustomEvent(TASK_STORE_RETRY_REQUEST_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-store-recovery": CaffoldTaskStoreRecovery;
  }
}
