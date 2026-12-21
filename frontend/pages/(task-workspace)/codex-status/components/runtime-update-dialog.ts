import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./runtime-update-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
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
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);

  override render() {
    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        .heading=${message(copy.updateCodex)}
        .keyboardId=${"codex-runtime-update"}
        @close=${this.handleClose}
      >
        <p slot="description">${message(copy.caffoldRunsTheOfficialCodexAppServerUpdater)}</p>
        <p slot="description">${message(copy.whenTheInstalledAppServerVersionChanges)}</p>
        <p slot="description">${message(copy.ifWorkMustNotStopUpdateAfterItFinishes)}</p>
        <button
          ${this.hints.button({
            id: "cancel",
            label: message(copy.cancel),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="codex-update-dialog-button"
          type="button"
          value="cancel"
          autofocus
        >${inlineIcon("X", "", "codex-update-dialog-button-icon")}${message(copy.cancel)}</button>
        <button
          ${this.hints.button({
            id: "update",
            label: message(copy.updateCodex2),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="codex-update-dialog-button"
          data-emphasis="primary"
          type="button"
          value="update"
        >${inlineIcon("CircleArrowUp", "", "codex-update-dialog-button-icon")}${message(copy.updateCodex2)}</button>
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
