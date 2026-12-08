import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import { copy } from "./runtime-restart-dialog.locale.js";
import "#app/keyboard-navigation/components/presentation.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./runtime-restart-dialog.css.js";

export const CODEX_RUNTIME_RESTART_CONFIRMED_EVENT =
  "caffold:codex-runtime-restart-confirmed";

@customElement("caffold-codex-runtime-restart-dialog")
export class CaffoldCodexRuntimeRestartDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".codex-runtime-dialog-button"),
    scopedStyle(actionIcon, ".codex-runtime-dialog-button-icon"),
    styles,
  ];

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly dialog = new DrawnRef<HTMLDialogElement>(this);

  override render() {
    return html`
      <dialog
        ${drawn(this.dialog)}
        ${this.keyboard.modal({ id: "codex-runtime-restart" })}
        closedby="any"
        aria-labelledby="codex-runtime-dialog-title"
        aria-describedby="codex-runtime-dialog-description"
        @close=${this.handleClose}
      >
        <form method="dialog" class="codex-runtime-dialog-card">
          <h2 id="codex-runtime-dialog-title">${message(copy.restartCodexRuntime)}</h2>
          <p id="codex-runtime-dialog-description">
            ${message(copy.waitForRunningTasksAndTestsFinishRestartsShared)}
          </p>
          <footer>
            <button
              ${this.hints.button({
                id: "cancel",
                label: message(copy.cancel),
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              class="codex-runtime-dialog-button"
              type="submit"
              value="cancel"
              autofocus
            >${inlineIcon("X", "", "codex-runtime-dialog-button-icon")}${message(copy.cancel)}</button>
            <button
              ${this.hints.button({
                id: "restart",
                label: message(copy.restartCodex),
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              class="codex-runtime-dialog-button"
              data-emphasis="primary"
              type="submit"
              value="restart"
            >${inlineIcon("RotateCw", "", "codex-runtime-dialog-button-icon")}${message(copy.restartCodex)}</button>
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
    if (this.dialog.value?.returnValue !== "restart") {
      return;
    }
    this.dispatchEvent(
      new CustomEvent(CODEX_RUNTIME_RESTART_CONFIRMED_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-codex-runtime-restart-dialog": CaffoldCodexRuntimeRestartDialog;
  }
}
