import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import { message, pluralRules } from "#app/localization.js";
import { copy } from "./archived-delete-dialog.locale.js";
import "#app/keyboard-navigation/components/presentation.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import type { ArchivedDeleteTarget } from "../task-navigator-intent-event.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./archived-delete-dialog.css.js";

export interface TaskArchivedDeleteConfirmedDetail {
  threadIds: readonly string[];
}

export const TASK_ARCHIVED_DELETE_CONFIRMED_EVENT =
  "caffold:task-archived-delete-confirmed";

@customElement("caffold-task-archived-delete-dialog")
export class CaffoldTaskArchivedDeleteDialog extends CaffoldElement {
  @state()
  private accessor target: ArchivedDeleteTarget | null = null;

  static override styles = [
    scopedStyle(buttonStyle, ".task-delete-dialog-button"),
    scopedStyle(actionIcon, ".task-delete-dialog-button-icon"),
    styles,
  ];

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly dialog = new DrawnRef<HTMLDialogElement>(this);

  override render() {
    const target = this.target;
    const group = target?.kind === "group" ? target : null;
    const count = group?.threadIds.length ?? 1;
    const targetKey = target
      ? targetThreadIds(target).map(encodeURIComponent).join(",")
      : "";
    return html`
      <dialog
        ${drawn(this.dialog)}
        ${this.keyboard.modal({
          id: `archived-task-delete:${targetKey}`,
        })}
        closedby="any"
        aria-labelledby="task-delete-dialog-title"
        aria-describedby="task-delete-target task-delete-dialog-description"
        @close=${this.handleClose}
      >
        <form method="dialog" class="task-delete-dialog-card">
          <h2 id="task-delete-dialog-title">
            ${
              group
                ? message(
                    pluralRules().select(count) === "one"
                      ? copy.deleteOne
                      : copy.deleteMany,
                    { count },
                  )
                : message(copy.permanentlyDeleteArchivedTask)
            }
          </h2>
          <p id="task-delete-target" class="task-delete-dialog-task"
            >${target?.kind === "task" ? target.title : group?.label}</p
          >
          <p id="task-delete-dialog-description">
            ${message(copy.deletesAgentConversationHistoryAndCaffoldOwnedTaskData)}<br>
            ${message(copy.itCannotBeRestored)}
          </p>
          <p class="task-delete-dialog-preserved">
            ${
              count === 1
                ? message(copy.yourLocalGitBranchWillBeKept)
                : message(copy.yourLocalGitBranchesWillBeKept)
            }
          </p>
          <footer class="task-delete-dialog-actions">
            <button
              ${this.hints.button({
                id: "cancel",
                label: message(copy.cancel),
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              type="submit"
              class="task-delete-dialog-button"
              value="cancel"
              autofocus
            >${inlineIcon("X", "", "task-delete-dialog-button-icon")}${message(copy.cancel)}
            </button>
            <button
              ${this.hints.button({
                id: "delete",
                label: message(copy.deletePermanently),
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              data-emphasis="danger"
              type="submit"
              class="task-delete-dialog-button"
              value="delete"
            >${inlineIcon("Trash2", "", "task-delete-dialog-button-icon")}${message(copy.deletePermanently)}
            </button>
          </footer>
        </form>
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </dialog>
    `;
  }

  open(target: ArchivedDeleteTarget) {
    const dialog = this.dialog.value;
    if (!dialog || dialog.open) {
      return;
    }
    this.target = target;
    dialog.returnValue = "";
    dialog.showModal();
  }

  keyboardNavigationContexts() {
    return this.keyboard.contexts({
      actionHints: (pull) => this.hints.scope(pull),
    });
  }

  private handleClose() {
    const dialog = this.dialog.value;
    // A close event that arrives after the dialog was opened again belongs
    // to the earlier Task.
    if (!dialog || dialog.open) {
      return;
    }
    const target = this.target;
    const confirmed = dialog.returnValue === "delete";
    this.target = null;
    if (!confirmed || !target) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<TaskArchivedDeleteConfirmedDetail>(
        TASK_ARCHIVED_DELETE_CONFIRMED_EVENT,
        {
          bubbles: true,
          composed: true,
          detail: {
            threadIds: targetThreadIds(target),
          },
        },
      ),
    );
  }
}

function targetThreadIds(target: ArchivedDeleteTarget) {
  return target.kind === "task" ? [target.threadId] : target.threadIds;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-archived-delete-dialog": CaffoldTaskArchivedDeleteDialog;
  }

  interface HTMLElementEventMap {
    [TASK_ARCHIVED_DELETE_CONFIRMED_EVENT]: CustomEvent<TaskArchivedDeleteConfirmedDetail>;
  }
}
