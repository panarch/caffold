import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./runtime-restart-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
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
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);

  override render() {
    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        .heading=${message(copy.restartCodexRuntime)}
        .keyboardId=${"codex-runtime-restart"}
        @close=${this.handleClose}
      >
        <p slot="description">
          ${message(copy.waitForRunningTasksAndTestsFinishRestartsShared)}
        </p>
        <button
          ${this.hints.button({
            id: "cancel",
            label: message(copy.cancel),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="codex-runtime-dialog-button"
          type="button"
          value="cancel"
          autofocus
        >${inlineIcon("X", "", "codex-runtime-dialog-button-icon")}${message(copy.cancel)}</button>
        <button
          ${this.hints.button({
            id: "restart",
            label: message(copy.restartCodex),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="codex-runtime-dialog-button"
          data-emphasis="primary"
          type="button"
          value="restart"
        >${inlineIcon("RotateCw", "", "codex-runtime-dialog-button-icon")}${message(copy.restartCodex)}</button>
      </caffold-form-dialog>
    `;
  }

  open() {
    this.dialog.value?.show();
  }

  close() {
    this.dialog.value?.close();
  }

  keyboardNavigationContexts() {
    return (
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
      }) ?? []
    );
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
