import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { directionalValue, message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./runtime-restart-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./runtime-restart-dialog.css.js";

export const RUNTIME_RESTART_CONFIRMED_EVENT =
  "caffold:runtime-restart-confirmed";

@customElement("caffold-settings-runtime-restart-dialog")
export class CaffoldSettingsRuntimeRestartDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".runtime-dialog-button"),
    scopedStyle(actionIcon, ".runtime-dialog-button-icon"),
    styles,
  ];

  @property() accessor agentName = "Claude";

  private readonly hints = new ActionHints(this);
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);

  override render() {
    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        .heading=${message(copy.restartAgentNameRuntime, { agentName: directionalValue(this.agentName) })}
        .keyboardId=${"runtime-restart"}
        @close=${this.handleClose}
      >
        <p slot="description">
          ${message(copy.stopsAgentNameRunnerAndEndsEveryRunningAgentName2Turn, { agentName: directionalValue(this.agentName), agentName2: this.agentName })}
        </p>
        <button
          ${this.hints.button({
            id: "cancel",
            label: message(copy.cancel),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="runtime-dialog-button"
          type="button"
          value="cancel"
          autofocus
        >${inlineIcon("X", "", "runtime-dialog-button-icon")}${message(copy.cancel)}</button>
        <button
          ${this.hints.button({
            id: "restart",
            label: message(copy.restartAgentName, {
              agentName: directionalValue(this.agentName),
            }),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="runtime-dialog-button"
          data-emphasis="primary"
          type="button"
          value="restart"
        >${inlineIcon("RotateCw", "", "runtime-dialog-button-icon")}${message(copy.restartAgentName, { agentName: directionalValue(this.agentName) })}</button>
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
      new CustomEvent(RUNTIME_RESTART_CONFIRMED_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-runtime-restart-dialog": CaffoldSettingsRuntimeRestartDialog;
  }
}
