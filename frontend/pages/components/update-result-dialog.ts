import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { message } from "#app/localization.js";
import { ACTION_HINT_ACTION, ActionHints } from "../../action-hints.js";
import type { CaffoldUpdateAttempt } from "../../api.js";
import { DrawnRef, drawn } from "../../components/drawn-refs.js";
import { KeyboardContexts } from "../../keyboard-navigation.js";
import { copy } from "./update-result-dialog.locale.js";
import "../../keyboard-navigation/components/presentation.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./update-result-dialog.css.js";

type UpdateResultNotice = { title: string; description: string };

/**
 * Tells this browser that an update of Caffold did not stick. It only
 * informs, so its one button closes it.
 */
@customElement("caffold-update-result-dialog")
export class CaffoldUpdateResultDialog extends CaffoldElement {
  @state()
  private accessor notice: UpdateResultNotice | null = null;

  static override styles = [
    scopedStyle(buttonStyle, ".update-result-dialog-button"),
    scopedStyle(actionIcon, ".update-result-dialog-button-icon"),
    styles,
  ];

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly dialog = new DrawnRef<HTMLDialogElement>(this);

  override render() {
    return html`
      <dialog
        ${drawn(this.dialog)}
        ${this.keyboard.modal({ id: "app:update-result" })}
        closedby="any"
        aria-labelledby="caffold-update-result-title"
        aria-describedby="caffold-update-result-description"
      >
        <form method="dialog" class="update-result-dialog-card">
          <h2 id="caffold-update-result-title">${this.notice?.title}</h2>
          <p id="caffold-update-result-description">
            ${this.notice?.description}
          </p>
          <footer>
            <button
              ${this.hints.button({
                id: "ok",
                label: message(copy.oK),
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              class="update-result-dialog-button"
              data-emphasis="primary"
              type="submit"
              value="ok"
              autofocus
            >${inlineIcon("Check", "", "update-result-dialog-button-icon")}${message(copy.oK)}</button>
          </footer>
        </form>
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </dialog>
    `;
  }

  /** Shows what happened to the attempt, which must have failed. */
  open(attempt: CaffoldUpdateAttempt | null | undefined) {
    const notice = updateResultNotice(attempt);
    if (!notice) {
      return;
    }
    this.notice = notice;
    const dialog = this.dialog.value;
    if (!dialog || dialog.open) {
      return;
    }
    dialog.showModal();
  }

  keyboardNavigationContexts() {
    return this.keyboard.contexts({
      actionHints: (pull) => this.hints.scope(pull),
    });
  }
}

/**
 * The title and sentence for an attempt that ended with Caffold not updated
 * and not running as planned. Other outcomes are told elsewhere.
 */
export function updateResultNotice(
  attempt: CaffoldUpdateAttempt | null | undefined,
): UpdateResultNotice | null {
  const from = `${attempt?.fromVersion ?? ""}`;
  const reason = `${attempt?.reason ?? ""}`;
  const details = message(copy.seeSettingsAboutCaffoldForDetails);
  if (attempt?.outcome === "rolledBack") {
    return {
      title: message(copy.caffoldUpdateWasRolledBack),
      description: message(copy.reasonSoCaffoldFromWasRestoredDetails, {
        reason,
        from,
        details,
      }),
    };
  }
  if (attempt?.outcome === "restoreFailed") {
    return {
      title: message(copy.caffoldUpdateFailed),
      description: `${reason}. ${details}`,
    };
  }
  return null;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-update-result-dialog": CaffoldUpdateResultDialog;
  }
}
