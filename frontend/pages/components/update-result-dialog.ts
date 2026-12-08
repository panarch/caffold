import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ACTION_HINT_ACTION, ActionHints } from "../../action-hints.js";
import type { CaffoldUpdateAttempt } from "../../api.js";
import { DrawnRef, drawn } from "../../components/drawn-refs.js";
import { copy } from "./update-result-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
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
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);

  override render() {
    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        .heading=${this.notice?.title ?? ""}
        .keyboardId=${"app:update-result"}
      >
        <p slot="description">
          ${this.notice?.description}
        </p>
        <button
          ${this.hints.button({
            id: "ok",
            label: message(copy.oK),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          class="update-result-dialog-button"
          data-emphasis="primary"
          type="button"
          value="ok"
          autofocus
        >${inlineIcon("Check", "", "update-result-dialog-button-icon")}${message(copy.oK)}</button>
      </caffold-form-dialog>
    `;
  }

  /** Shows what happened to the attempt, which must have failed. */
  open(attempt: CaffoldUpdateAttempt | null | undefined) {
    const notice = updateResultNotice(attempt);
    if (!notice) {
      return;
    }
    this.notice = notice;
    this.dialog.value?.show();
  }

  keyboardNavigationContexts() {
    return (
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
      }) ?? []
    );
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
