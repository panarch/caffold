import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import { copy } from "./reset-credit-dialog.locale.js";
import "#app/keyboard-navigation/components/presentation.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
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
  private readonly keyboard = new KeyboardContexts(this);
  private readonly dialog = new DrawnRef<HTMLDialogElement>(this);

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
      <dialog
        ${drawn(this.dialog)}
        ${this.keyboard.modal({ id: "codex-reset-credit" })}
        closedby="any"
        aria-labelledby="codex-reset-credit-dialog-title"
        aria-describedby="codex-reset-credit-dialog-description"
        @close=${this.handleClose}
      >
        <form method="dialog" class="codex-reset-credit-dialog-card">
          <h2 id="codex-reset-credit-dialog-title">${heading}</h2>
          <p id="codex-reset-credit-dialog-description">${description}</p>
          <p data-reset-selection>${selection}</p>
          <footer>
            <button
              ${this.hints.button({
                id: "cancel",
                label: message(copy.cancel),
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              class="codex-reset-credit-dialog-button"
              type="submit"
              value="cancel"
              autofocus
            >${inlineIcon("X", "", "codex-reset-credit-dialog-button-icon")}${message(copy.cancel)}</button>
            <button
              ${this.hints.button({
                id: "use",
                label: action,
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              class="codex-reset-credit-dialog-button"
              data-emphasis="primary"
              type="submit"
              value="use"
            >${inlineIcon("TimerReset", "", "codex-reset-credit-dialog-button-icon")}${action}</button>
          </footer>
        </form>
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </dialog>
    `;
  }

  open(request: ResetCreditRequest = {}) {
    this.request = request;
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
