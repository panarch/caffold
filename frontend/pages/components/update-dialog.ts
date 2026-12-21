import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { pwaUpdateFeedback } from "#app/pages/pwa-update-feedback.js";
import type { PwaUpdateProgress } from "#app/pages/pwa-update-lifecycle.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ACTION_HINT_ACTION, ActionHints } from "../../action-hints.js";
import { DrawnRef, drawn } from "../../components/drawn-refs.js";
import { copy } from "./update-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./update-dialog.css.js";

export const CAFFOLD_UPDATE_LATER_EVENT = "caffold:update-later";
export const CAFFOLD_UPDATE_RELOAD_EVENT = "caffold:update-reload";

@customElement("caffold-update-dialog")
export class CaffoldUpdateDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".update-dialog-button"),
    scopedStyle(actionIcon, ".update-dialog-button-icon"),
    scopedStyle(
      busySpin,
      ".update-dialog-button.is-busy > .update-dialog-button-icon",
    ),
    styles,
  ];

  @property({ attribute: false })
  accessor progress: PwaUpdateProgress = null;

  private ownerClosed = false;
  private readonly dismiss = new DrawnRef<HTMLButtonElement>(this);
  private readonly hints = new ActionHints(this);
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);

  override render() {
    const feedback = pwaUpdateFeedback(this.progress);
    const dismiss = message(this.progress ? copy.close : copy.later);
    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        .heading=${feedback.status ?? message(copy.caffoldUpdateReady)}
        .keyboardId=${"app:update"}
        @close=${this.handleClose}
      >
        <p slot="description" role="status">
          ${
            feedback.notice ??
            html`${message(copy.newBuildReady)}<br>
            ${message(copy.reloadNowUseItOrKeepUsingCurrentBuild)}`
          }
        </p>
        <button
          ${drawn(this.dismiss)}
          ${this.hints.button({
            id: "later",
            label: dismiss,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="update-dialog-button"
          type="button"
          value=${this.progress ? "close" : "later"}
          autofocus
        >${inlineIcon(this.progress ? "X" : "Clock", "", "update-dialog-button-icon")}${dismiss}</button>
        <button
          ${this.hints.button({
            id: "reload",
            label: feedback.label,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="update-dialog-button ${feedback.busy ? "is-busy" : ""}"
          data-emphasis="primary"
          type="button"
          aria-busy=${feedback.busy}
          ?disabled=${feedback.busy}
          @click=${this.requestReload}
        >${inlineIcon(feedback.icon, "", "update-dialog-button-icon")}${feedback.label}</button>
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

  private requestReload() {
    // The busy action leaves the tab order. Keep focus inside the dialog.
    this.dismiss.value?.focus();
    this.dispatchEvent(
      new CustomEvent(CAFFOLD_UPDATE_RELOAD_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private handleClose() {
    if (this.ownerClosed) {
      this.ownerClosed = false;
      return;
    }
    if (!this.progress) {
      this.dispatchEvent(
        new CustomEvent(CAFFOLD_UPDATE_LATER_EVENT, {
          bubbles: true,
          composed: true,
        }),
      );
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-update-dialog": CaffoldUpdateDialog;
  }
}
