import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import {
  INCOMPLETE_TASK_ARCHIVE_CODE,
  type TaskResponseError,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import "#components/loading-text.js";

import secondaryButton from "#app/component-styles/secondary-button.css.js";
import styles from "./task-detail-notice.css.js";

type Domain = "git" | "github";

interface LoadErrorNotice {
  kind: "load-error";
  domain: Domain | null;
  error: Pick<TaskResponseError, "code" | "message" | "allowedActions">;
  hasMissingSection: boolean;
  archiving: boolean;
  archiveError: string | undefined;
}

export type TaskDetailNoticeSnapshot =
  | { kind: "select-task" }
  | { kind: "domain-loading"; domain: Domain }
  | LoadErrorNotice;

const ACTION_LABELS = {
  archive: "Archive task",
  "reconnect-section": "Reconnect Section folder",
  "delete-broken-task": "Delete task",
  "retry-task-detail": "Retry",
} as const;

export interface TaskDetailNoticeIntent {
  type: keyof typeof ACTION_LABELS;
}

/** What Task Detail shows while the selected Task cannot be read. */
@customElement("caffold-task-detail-notice")
export class CaffoldTaskDetailNotice extends CaffoldElement {
  static override styles = [
    scopedStyle(secondaryButton, ".task-secondary-button"),
    styles,
  ];

  @property({ attribute: false })
  accessor snapshot: TaskDetailNoticeSnapshot | null = null;

  private readonly hints = new ActionHints(this, { clipRoots: () => [this] });

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  override render() {
    const notice = this.snapshot;
    if (!notice) return nothing;
    if (notice.kind === "select-task") {
      return html`<p class="surface-message task-detail-state-message">Select a task.</p>`;
    }
    if (notice.domain) {
      const title = notice.domain === "git" ? "Git" : "GitHub";
      const failed = notice.kind === "load-error";
      return html`<section class="task-domain-pending" data-task-domain=${notice.domain} aria-label=${title}>
        <header><h2>${title}</h2></header>
        <div class="task-domain-pending-body" role=${failed ? "alert" : nothing}>
          <p>${
            failed
              ? (notice.error.message ??
                "Task details are temporarily unavailable.")
              : html`<caffold-loading-text>Loading Task context...</caffold-loading-text>`
          }</p>
          ${failed ? this.errorAction(notice) : nothing}
        </div>
      </section>`;
    }
    const { error } = notice;
    const heading =
      error.code === INCOMPLETE_TASK_ARCHIVE_CODE
        ? "Task archive is incomplete."
        : Array.isArray(error.allowedActions)
          ? "The task worktree is unavailable."
          : "Task details are temporarily unavailable.";
    return html`<section class="task-detail-load-error" role="alert">
      <p>${heading}</p>
      <p class="task-detail-error-message">${error.message}</p>
      ${this.errorAction(notice)}
    </section>`;
  }

  private errorAction(notice: LoadErrorNotice) {
    const type = recoveryAction(notice);
    if (!type) return nothing;
    const label = ACTION_LABELS[type];
    const archive = type === "archive";
    const busy = archive && notice.archiving;
    const button = html`<button
      ${this.hints.button({
        id: "load-error",
        label,
        action: archive
          ? ACTION_HINT_ACTION.TASK_ARCHIVE
          : ACTION_HINT_ACTION.BUTTON_ACTIVATE,
      })}
      type="button"
      class="task-secondary-button"
      data-task-action=${type}
      ?disabled=${busy}
      @click=${() => this.requestAction(type)}
    >${busy ? "Archiving..." : label}</button>`;
    // Keep focus on the same action. A different action gets its own button.
    return html`${keyed(type, button)}${
      archive && notice.archiveError !== undefined
        ? html`<p class="task-detail-error-message">${notice.archiveError}</p>`
        : nothing
    }`;
  }

  private requestAction(type: TaskDetailNoticeIntent["type"]) {
    this.dispatchEvent(
      new CustomEvent<TaskDetailNoticeIntent>(
        "caffold:task-detail-notice-intent",
        {
          bubbles: true,
          composed: true,
          detail: { type },
        },
      ),
    );
  }
}

// A missing Section can be reconnected unless the worktree itself is missing.
// A failure without an explicit list of actions offers Retry.
function recoveryAction({
  error,
  hasMissingSection,
}: LoadErrorNotice): TaskDetailNoticeIntent["type"] | null {
  const actions = error.allowedActions;
  if (actions?.includes("archiveTask")) return "archive";
  if (
    hasMissingSection &&
    error.code?.startsWith("managed_worktree_") &&
    error.code !== "managed_worktree_missing"
  ) {
    return "reconnect-section";
  }
  if (actions?.includes("deleteTask")) return "delete-broken-task";
  if (!actions || actions.includes("retry")) return "retry-task-detail";
  return null;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-detail-notice": CaffoldTaskDetailNotice;
  }
  interface HTMLElementEventMap {
    "caffold:task-detail-notice-intent": CustomEvent<TaskDetailNoticeIntent>;
  }
}
