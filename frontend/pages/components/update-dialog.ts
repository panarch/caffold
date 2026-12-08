import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ACTION_HINT_ACTION, ActionHints } from "../../action-hints.js";
import { DrawnRef, drawn } from "../../components/drawn-refs.js";
import { copy } from "./update-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./update-dialog.css.js";

export const CAFFOLD_UPDATE_LATER_EVENT = "caffold:update-later";
export const CAFFOLD_UPDATE_RELOAD_EVENT = "caffold:update-reload";

@customElement("caffold-update-dialog")
export class CaffoldUpdateDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".update-dialog-button"),
    scopedStyle(actionIcon, ".update-dialog-button-icon"),
    styles,
  ];

  private ownerClosed = false;
  private readonly hints = new ActionHints(this);
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);

  override render() {
    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        .heading=${message(copy.caffoldUpdateReady)}
        .keyboardId=${"app:update"}
        @close=${this.handleClose}
      >
        <p slot="description">
          ${message(copy.newBuildReady)}<br>
          ${message(copy.reloadNowUseItOrKeepUsingCurrentBuild)}
        </p>
        <button
          ${this.hints.button({
            id: "later",
            label: message(copy.later),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="update-dialog-button"
          type="button"
          value="later"
          autofocus
        >${inlineIcon("Clock", "", "update-dialog-button-icon")}${message(copy.later)}</button>
        <button
          ${this.hints.button({
            id: "reload",
            label: message(copy.reload),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="update-dialog-button"
          data-emphasis="primary"
          type="button"
          value="reload"
        >${inlineIcon("CircleArrowUp", "", "update-dialog-button-icon")}${message(copy.reload)}</button>
      </caffold-form-dialog>
    `;
  }

  // The dialog never tells a close that arrives after it opened again, so an
  // owner's close still waiting to be told is forgotten here.
  open() {
    this.ownerClosed = false;
    this.dialog.value?.show();
  }

  close() {
    const dialog = this.dialog.value;
    if (!dialog?.open) {
      return;
    }
    this.ownerClosed = true;
    dialog.close(undefined, { focusOpener: false });
  }

  keyboardNavigationContexts() {
    return (
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
      }) ?? []
    );
  }

  private handleClose() {
    if (this.ownerClosed) {
      this.ownerClosed = false;
      return;
    }
    const type =
      this.dialog.value?.returnValue === "reload"
        ? CAFFOLD_UPDATE_RELOAD_EVENT
        : CAFFOLD_UPDATE_LATER_EVENT;
    this.dispatchEvent(
      new CustomEvent(type, { bubbles: true, composed: true }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-update-dialog": CaffoldUpdateDialog;
  }
}
