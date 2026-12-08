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
import { message as translate } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./task-detail-notice.locale.js";
import "#components/loading-text.js";
import "./task-detail-notice/components/broken-delete-dialog.js";
import { inlineIcon } from "#components/icons.js";
import type { CaffoldBrokenTaskDeleteDialog } from "./task-detail-notice/components/broken-delete-dialog.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./task-detail-notice.css.js";

type Domain = "git" | "github";

interface LoadErrorNotice {
  kind: "load-error";
  domain: Domain | null;
  threadId: string;
  title: string | undefined;
  error: TaskResponseError;
  hasMissingSection: boolean;
  archiving: boolean;
  archiveError: string | undefined;
}

export type TaskDetailNoticeSnapshot =
  | { kind: "select-task" }
  | { kind: "domain-loading"; domain: Domain }
  | LoadErrorNotice;

const ACTION_LABELS = {
  get archive() {
    return translate(copy.archiveTask);
  },
  get "reconnect-section"() {
    return translate(copy.reconnectSectionFolder);
  },
  get "delete-broken-task"() {
    return translate(copy.deleteTask);
  },
  get "retry-task-detail"() {
    return translate(copy.retry);
  },
} as const;

type RecoveryAction = keyof typeof ACTION_LABELS;

const ACTION_ICONS: Record<RecoveryAction, string> = {
  archive: "Archive",
  "reconnect-section": "FolderSearch",
  "delete-broken-task": "Trash2",
  "retry-task-detail": "RefreshCw",
};

export interface TaskDetailNoticeIntent {
  type: Exclude<RecoveryAction, "delete-broken-task">;
}

/** What Task Detail shows while the selected Task cannot be read. */
@customElement("caffold-task-detail-notice")
export class CaffoldTaskDetailNotice extends CaffoldElement {
  static override styles = [
    scopedStyle(actionIcon, ".task-action-icon"),
    scopedStyle(buttonStyle, ".task-secondary-button"),
    styles,
  ];

  @property({ attribute: false })
  accessor snapshot: TaskDetailNoticeSnapshot | null = null;

  private readonly hints = new ActionHints(this, { clipRoots: () => [this] });
  private readonly deleteDialog = new DrawnRef<CaffoldBrokenTaskDeleteDialog>(
    this,
  );

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  keyboardNavigationContexts() {
    return this.deleteDialog.value?.keyboardNavigationContexts() ?? [];
  }

  deactivate() {
    this.deleteDialog.value?.reset();
  }

  override render() {
    const notice = this.snapshot;
    if (!notice) return nothing;
    const action = notice.kind === "load-error" ? recoveryAction(notice) : null;
    return html`${this.message(notice, action)}${
      action === "delete-broken-task"
        ? html`<caffold-broken-task-delete-dialog
          ${drawn(this.deleteDialog)}
          .task=${notice}
        ></caffold-broken-task-delete-dialog>`
        : nothing
    }`;
  }

  private message(
    notice: TaskDetailNoticeSnapshot,
    action: RecoveryAction | null,
  ) {
    if (notice.kind === "select-task") {
      return html`<p class="surface-message task-detail-state-message">${translate(copy.selectTask)}</p>`;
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
                translate(copy.taskDetailsAreTemporarilyUnavailable))
              : html`<caffold-loading-text>${translate(copy.loadingTaskContext)}</caffold-loading-text>`
          }</p>
          ${failed && action ? this.errorAction(notice, action) : nothing}
        </div>
      </section>`;
    }
    const { error } = notice;
    const heading =
      error.code === INCOMPLETE_TASK_ARCHIVE_CODE
        ? translate(copy.taskArchiveIncomplete)
        : Array.isArray(error.allowedActions)
          ? translate(copy.taskWorktreeUnavailable)
          : translate(copy.taskDetailsAreTemporarilyUnavailable);
    return html`<section class="task-detail-load-error" role="alert">
      <p>${heading}</p>
      <p class="task-detail-error-message">${error.message}</p>
      ${action ? this.errorAction(notice, action) : nothing}
    </section>`;
  }

  private errorAction(notice: LoadErrorNotice, type: RecoveryAction) {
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
      @click=${(event: MouseEvent) => this.requestAction(type, event)}
    >${inlineIcon(ACTION_ICONS[type], "", "task-action-icon")}${busy ? translate(copy.archiving) : label}</button>`;
    // Keep focus on the same action. A different action gets its own button.
    return html`${keyed(type, button)}${
      archive && notice.archiveError !== undefined
        ? html`<p class="task-detail-error-message">${notice.archiveError}</p>`
        : nothing
    }`;
  }

  private requestAction(type: RecoveryAction, event: MouseEvent) {
    if (type === "delete-broken-task") {
      // Give the native modal its return target for pointer and keyboard activation.
      (event.currentTarget as HTMLButtonElement).focus({ preventScroll: true });
      this.deleteDialog.value?.openTask();
      return;
    }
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
}: LoadErrorNotice): RecoveryAction | null {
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
