import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { message } from "#app/localization.js";
import { ACTION_HINT_ACTION, ActionHints } from "../../action-hints.js";
import { DrawnRef, drawn } from "../../components/drawn-refs.js";
import { KeyboardContexts } from "../../keyboard-navigation.js";
import { copy } from "./update-dialog.locale.js";
import "../../keyboard-navigation/components/presentation.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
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
  private readonly keyboard = new KeyboardContexts(this);
  private readonly dialog = new DrawnRef<HTMLDialogElement>(this);

  override render() {
    return html`
      <dialog
        ${drawn(this.dialog)}
        ${this.keyboard.modal({ id: "app:update" })}
        closedby="any"
        aria-labelledby="caffold-update-dialog-title"
        aria-describedby="caffold-update-dialog-description"
        @close=${this.handleClose}
      >
        <form method="dialog" class="update-dialog-card">
          <h2 id="caffold-update-dialog-title">${message(copy.caffoldUpdateReady)}</h2>
          <p id="caffold-update-dialog-description">
            ${message(copy.newBuildReady)}<br>
            ${message(copy.reloadNowUseItOrKeepUsingCurrentBuild)}
          </p>
          <footer>
            <button
              ${this.hints.button({
                id: "later",
                label: message(copy.later),
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              class="update-dialog-button"
              type="submit"
              value="later"
              autofocus
            >${inlineIcon("Clock", "", "update-dialog-button-icon")}${message(copy.later)}</button>
            <button
              ${this.hints.button({
                id: "reload",
                label: message(copy.reload),
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              class="update-dialog-button"
              data-emphasis="primary"
              type="submit"
              value="reload"
            >${inlineIcon("CircleArrowUp", "", "update-dialog-button-icon")}${message(copy.reload)}</button>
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
    const dialog = this.dialog.value;
    if (!dialog?.open) {
      return;
    }
    this.ownerClosed = true;
    dialog.close();
  }

  keyboardNavigationContexts() {
    return this.keyboard.contexts({
      actionHints: (pull) => this.hints.scope(pull),
    });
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
