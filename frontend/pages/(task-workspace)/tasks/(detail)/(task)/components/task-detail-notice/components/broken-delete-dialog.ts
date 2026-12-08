import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { deleteTask, getTask, type TaskResponseError } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./broken-delete-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";
import type { BrokenTaskDeleteIntent } from "#tasks/(detail)/task-detail-intent-event.js";
import { TASK_DETAIL_INTENT_EVENT } from "#tasks/(detail)/task-detail-intent-event.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./broken-delete-dialog.css.js";

// The Task a broken worktree keeps from opening, as its Task screen holds it.
interface BrokenTaskContext {
  threadId: string;
  title?: string | null;
  error: TaskResponseError | null;
}

type Phase = "idle" | "confirming" | "deleting";
type PhaseEvent =
  | "open"
  | "cancel"
  | "confirm"
  | "success"
  | "failure"
  | "refused"
  | "reset";

// One authority owns the UI phase. Diagnosis and request identity are data,
// independent of the native dialog's open attribute and transport state.
const EDGES: Readonly<Record<Phase, Partial<Record<PhaseEvent, Phase>>>> = {
  idle: { open: "confirming", reset: "idle" },
  confirming: { cancel: "idle", confirm: "deleting", reset: "idle" },
  deleting: {
    success: "idle",
    failure: "confirming",
    refused: "idle",
    reset: "idle",
  },
};

/**
 * Asks before deleting a Task whose worktree Caffold cannot check, and
 * deletes it with the worktree its diagnosis named.
 */
@customElement("caffold-broken-task-delete-dialog")
export class CaffoldBrokenTaskDeleteDialog extends CaffoldElement {
  @state()
  private accessor phase: Phase = "idle";
  @state()
  private accessor target: BrokenTaskContext | null = null;
  @state()
  private accessor failure: Error | null = null;

  static override styles = [
    scopedStyle(buttonStyle, ".broken-delete-button"),
    scopedStyle(actionIcon, ".broken-delete-button-icon"),
    styles,
  ];

  private generation = 0;
  private context: BrokenTaskContext | null = null;
  private readonly hints = new ActionHints(this);
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.reset();
  }

  set task(context: BrokenTaskContext | null) {
    const error = context?.error;
    const next =
      error?.allowedActions?.includes("deleteTask") && error.worktreeId
        ? context
        : null;
    if (
      this.context?.threadId !== next?.threadId ||
      this.context?.error?.worktreeId !== next?.error?.worktreeId
    ) {
      this.reset();
    }
    this.context = next;
    if (this.phase === "confirming" && next) {
      this.target = { ...next };
    }
  }

  openTask() {
    if (!this.context || !this.transition("open")) {
      return false;
    }
    this.target = { ...this.context };
    this.failure = null;
    this.dialog.value?.show();
    return true;
  }

  keyboardNavigationContexts() {
    return (
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
      }) ?? []
    );
  }

  override render() {
    const target = this.target;
    const missing = Boolean(target?.error?.worktreeMissing);
    const deleting = this.phase === "deleting";
    const title = !target
      ? ""
      : missing
        ? message(copy.deleteTaskWithMissingWorktree)
        : message(copy.deleteTaskAndRemainingWorktreeFiles);
    const description = !target
      ? ""
      : missing
        ? message(
            copy.worktreeFolderMissingPermanentlyDeletesConversationAndCaffoldOwned,
          )
        : message(
            copy.caffoldCannotCheckForUncommittedChangesInWorktreePermanently,
          );
    return html`<caffold-form-dialog
      ${drawn(this.dialog)}
      danger
      .heading=${title}
      .keyboardId=${`broken-task-delete:${target?.threadId ?? ""}`}
      .busy=${deleting}
      @cancel=${this.handleCancel}
      @close=${this.handleClose}
    >
      <p slot="description" class="broken-delete-task" data-broken-delete-task
        >${target ? target.title || target.threadId : ""}</p
      >
      <p slot="description" class="broken-delete-path" data-broken-delete-path
        >${target?.error?.worktreePath ?? ""}</p
      >
      <p slot="description" data-broken-delete-description>${description}</p>
      <p slot="description">${message(copy.localGitBranchesWillBeKept)}</p>
      <p
        class="broken-delete-error"
        data-broken-delete-error
        role="alert"
        ?hidden=${!this.failure}
      >${this.failure?.message ?? ""}</p>
      <button
        ${this.hints.button({
          id: "cancel",
          label: message(copy.cancel),
          action: ACTION_HINT_ACTION.DIALOG_BUTTON,
        })}
        slot="actions"
        type="button"
        class="broken-delete-button"
        value="cancel"
        autofocus
        ?disabled=${deleting}
      >${inlineIcon("X", "", "broken-delete-button-icon")}${message(copy.cancel)}</button>
      <button
        ${this.hints.button({
          id: "delete",
          label: message(copy.deleteTask),
          action: ACTION_HINT_ACTION.DIALOG_BUTTON,
        })}
        slot="actions"
        data-emphasis="danger"
        type="button"
        class="broken-delete-button"
        ?disabled=${deleting}
        @click=${this.handleDelete}
      >${inlineIcon("Trash2", "", "broken-delete-button-icon")}${deleting ? message(copy.deleting) : message(copy.deleteTask)}</button>
    </caffold-form-dialog>`;
  }

  private transition(event: PhaseEvent) {
    const next = EDGES[this.phase][event];
    if (!next) {
      return false;
    }
    this.phase = next;
    return true;
  }

  // Ends the dialog and any delete in flight, for an owner that leaves the
  // Task.
  reset() {
    this.generation += 1;
    this.transition("reset");
    this.target = null;
    this.dialog.value?.close(undefined, { focusOpener: false });
  }

  private async confirm() {
    const target = this.target;
    const worktreeId = target?.error?.worktreeId;
    if (!target || !worktreeId || !this.transition("confirm")) {
      return;
    }
    const generation = ++this.generation;
    this.failure = null;
    const current = () =>
      this.isConnected &&
      this.generation === generation &&
      this.target === target;
    try {
      await deleteTask(target.threadId, {
        confirmBrokenWorktreeDeletion: true,
        expectedWorktreeId: worktreeId,
      });
      if (!current()) {
        return;
      }
      this.transition("success");
      this.dialog.value?.close();
      this.intent({ type: "task-deleted", threadId: target.threadId });
    } catch (error) {
      if (!current()) {
        return;
      }
      // Ask the owning source again after a partial failure. A failed request
      // does not prove that the original confirmation remains eligible.
      let diagnostic: TaskResponseError | null = null;
      try {
        await getTask(target.threadId);
      } catch (latest) {
        diagnostic = latest as TaskResponseError;
      }
      if (!current()) {
        return;
      }
      const eligible =
        diagnostic?.allowedActions?.includes("deleteTask") &&
        diagnostic.worktreeId === worktreeId;
      if (eligible) {
        this.transition("failure");
        this.failure = error instanceof Error ? error : new Error(`${error}`);
        this.intent({
          type: "broken-delete-error",
          threadId: target.threadId,
          error: diagnostic,
        });
      } else {
        this.transition("refused");
        this.dialog.value?.close();
        this.intent({
          type: "broken-delete-error",
          threadId: target.threadId,
          error: diagnostic ?? error,
        });
      }
    }
  }

  private handleDelete() {
    void this.confirm();
  }

  private handleCancel(event: Event) {
    if (this.phase === "deleting") {
      event.preventDefault();
    }
  }

  private handleClose() {
    if (this.transition("cancel")) {
      this.target = null;
    }
  }

  private intent(detail: BrokenTaskDeleteIntent) {
    this.dispatchEvent(
      new CustomEvent<BrokenTaskDeleteIntent>(TASK_DETAIL_INTENT_EVENT, {
        bubbles: true,
        composed: true,
        detail,
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-broken-task-delete-dialog": CaffoldBrokenTaskDeleteDialog;
  }
}
