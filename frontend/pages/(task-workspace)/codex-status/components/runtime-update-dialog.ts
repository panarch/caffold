import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import { copy } from "./runtime-update-dialog.locale.js";
import "#app/keyboard-navigation/components/presentation.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./runtime-update-dialog.css.js";

export const CODEX_RUNTIME_UPDATE_CONFIRMED_EVENT =
  "caffold:codex-runtime-update-confirmed";

@customElement("caffold-codex-runtime-update-dialog")
export class CaffoldCodexRuntimeUpdateDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".codex-update-dialog-button"),
    scopedStyle(actionIcon, ".codex-update-dialog-button-icon"),
    styles,
  ];

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly dialog = new DrawnRef<HTMLDialogElement>(this);

  override render() {
    return html`
      <dialog
        ${drawn(this.dialog)}
        ${this.keyboard.modal({ id: "codex-runtime-update" })}
        closedby="any"
        aria-labelledby="codex-update-dialog-title"
        aria-describedby="codex-update-dialog-description"
        @close=${this.handleClose}
      >
        <form method="dialog" class="codex-update-dialog-card">
          <h2 id="codex-update-dialog-title">${message(copy.updateCodex)}</h2>
          <p id="codex-update-dialog-description">
            ${message(copy.waitForRunningTasksAndTestsFinishCaffoldRuns)}
          </p>
          <footer>
            <button
              ${this.hints.button({
                id: "cancel",
                label: message(copy.cancel),
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              class="codex-update-dialog-button"
              type="submit"
              value="cancel"
              autofocus
            >${inlineIcon("X", "", "codex-update-dialog-button-icon")}${message(copy.cancel)}</button>
            <button
              ${this.hints.button({
                id: "update",
                label: message(copy.updateCodex2),
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              class="codex-update-dialog-button"
              data-emphasis="primary"
              type="submit"
              value="update"
            >${inlineIcon("CircleArrowUp", "", "codex-update-dialog-button-icon")}${message(copy.updateCodex2)}</button>
          </footer>
        </form>
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </dialog>
    `;
  }

  open() {
    const dialog = this.dialog.value;
    if (!dialog || dialog.open) {
      return;
    }
    dialog.returnValue = "";
    dialog.showModal();
  }

  close() {
    this.dialog.value?.close();
  }

  keyboardNavigationContexts() {
    return this.keyboard.contexts({
      actionHints: (pull) => this.hints.scope(pull),
    });
  }

  private handleClose() {
    if (this.dialog.value?.returnValue !== "update") {
      return;
    }
    this.dispatchEvent(
      new CustomEvent(CODEX_RUNTIME_UPDATE_CONFIRMED_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-codex-runtime-update-dialog": CaffoldCodexRuntimeUpdateDialog;
  }
}
