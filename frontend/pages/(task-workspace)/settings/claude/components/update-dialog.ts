import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./update-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./update-dialog.css.js";

export const CLAUDE_UPDATE_CONFIRMED_EVENT = "caffold:claude-update-confirmed";

@customElement("caffold-settings-claude-update-dialog")
export class CaffoldSettingsClaudeUpdateDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".claude-update-dialog-button"),
    scopedStyle(actionIcon, ".claude-update-dialog-button-icon"),
    styles,
  ];

  private readonly hints = new ActionHints(this);
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);

  override render() {
    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        .heading=${message(copy.updateClaudeCodeQuestion)}
        .keyboardId=${"claude-update"}
        @close=${this.handleClose}
      >
        <p slot="description">${message(copy.caffoldRunsClaudeCodesOwnUpdater)}</p>
        <p slot="description">${message(copy.whenTheVersionChangesCaffoldRestartsTheClaudeRuntime)}</p>
        <p slot="description">${message(copy.ifWorkMustNotStopUpdateAfterItFinishes)}</p>
        <button
          ${this.hints.button({
            id: "cancel",
            label: message(copy.cancel),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="claude-update-dialog-button"
          type="button"
          value="cancel"
          autofocus
        >${inlineIcon("X", "", "claude-update-dialog-button-icon")}${message(copy.cancel)}</button>
        <button
          ${this.hints.button({
            id: "update",
            label: message(copy.updateClaudeCode),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="claude-update-dialog-button"
          data-emphasis="primary"
          type="button"
          value="update"
        >${inlineIcon("CircleArrowUp", "", "claude-update-dialog-button-icon")}${message(copy.updateClaudeCode)}</button>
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
    if (this.dialog.value?.returnValue !== "update") {
      return;
    }
    this.dispatchEvent(
      new CustomEvent(CLAUDE_UPDATE_CONFIRMED_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-claude-update-dialog": CaffoldSettingsClaudeUpdateDialog;
  }
}
