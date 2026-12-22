import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./reset-credit-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./reset-credit-dialog.css.js";

export interface CodexResetCreditConfirmedDetail {
  creditId: string | null;
}

export const CODEX_RESET_CREDIT_CONFIRMED_EVENT =
  "caffold:codex-reset-credit-confirmed";

type ResetCreditRequest = {
  creditId?: string | null;
  title?: string | null;
  expiry?: string | null;
  retry?: boolean;
};

@customElement("caffold-codex-reset-credit-dialog")
export class CaffoldCodexResetCreditDialog extends CaffoldElement {
  @state()
  private accessor request: ResetCreditRequest = {};

  static override styles = [
    scopedStyle(buttonStyle, ".codex-reset-credit-dialog-button"),
    scopedStyle(actionIcon, ".codex-reset-credit-dialog-button-icon"),
    styles,
  ];

  private readonly hints = new ActionHints(this);
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);

  override render() {
    const { creditId, title, expiry, retry = false } = this.request;
    const heading = retry
      ? message(copy.retryResetRequest)
      : message(copy.useCodexResetCredit);
    const description = retry
      ? message(copy.caffoldWillRetrySameRequestSoCodexWillNot)
      : message(copy.codexWillUseOneResetCreditIfEligibleRate);
    const selection = creditId
      ? `${title || message(copy.rateLimitReset)}${expiry ? message(copy.expiresExpiry, { expiry }) : message(copy.expirationUnknown)}`
      : message(copy.codexWillChooseAvailableCreditExpirationNotKnownIn);
    const action = retry
      ? message(copy.retryRequest)
      : message(copy.useResetCredit);

    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        .heading=${heading}
        .keyboardId=${"codex-reset-credit"}
        @close=${this.handleClose}
      >
        <p slot="description">${description}</p>
        <p slot="description" data-reset-selection>${selection}</p>
        <button
          ${this.hints.button({
            id: "cancel",
            label: message(copy.cancel),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="codex-reset-credit-dialog-button"
          type="button"
          value="cancel"
          autofocus
        >${inlineIcon("X", "", "codex-reset-credit-dialog-button-icon")}${message(copy.cancel)}</button>
        <button
          ${this.hints.button({
            id: "use",
            label: action,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="codex-reset-credit-dialog-button"
          data-emphasis="primary"
          type="button"
          value="use"
        >${inlineIcon("TimerReset", "", "codex-reset-credit-dialog-button-icon")}${action}</button>
      </caffold-form-dialog>
    `;
  }

  open(request: ResetCreditRequest = {}) {
    this.request = request;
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
    if (this.dialog.value?.returnValue !== "use") {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<CodexResetCreditConfirmedDetail>(
        CODEX_RESET_CREDIT_CONFIRMED_EVENT,
        {
          bubbles: true,
          composed: true,
          detail: { creditId: this.request.creditId ?? null },
        },
      ),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-codex-reset-credit-dialog": CaffoldCodexResetCreditDialog;
  }

  interface HTMLElementEventMap {
    [CODEX_RESET_CREDIT_CONFIRMED_EVENT]: CustomEvent<CodexResetCreditConfirmedDetail>;
  }
}
