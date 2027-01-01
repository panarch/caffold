import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { directionalValue, message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";
import "../../alert.js";
import { copy } from "./key-removal-dialog.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./key-removal-dialog.css.js";

export const SETTINGS_KEY_REMOVE_EVENT = "caffold:settings-key-remove";

export interface SettingsKeyRemoveDetail {
  provider: string;
}

/** Asks whether to remove the API key saved for one provider. */
@customElement("caffold-settings-key-removal-dialog")
export class CaffoldSettingsKeyRemovalDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".action"),
    scopedStyle(actionIcon, ".action-icon"),
    styles,
  ];

  @property({ attribute: false })
  accessor provider = "";
  @property({ attribute: false })
  accessor name = "";
  // What stops working without the key, when more does than this provider.
  @property({ attribute: false })
  accessor note: string | undefined;
  @property({ attribute: false })
  accessor busy = false;
  // Why the key was not removed.
  @property({ attribute: false })
  accessor failure = "";

  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);
  private readonly hints = new ActionHints(this);

  override render() {
    const cancel = message(copy.cancel);
    const remove = message(copy.remove);

    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        danger
        .heading=${message(copy.removeNameAPIKey, { name: directionalValue(this.name) })}
        .busy=${this.busy}
        .keyboardId=${"settings-key-removal"}
        @cancel=${this.refuseWhileBusy}
        @close=${() => this.dispatchEvent(new Event("close"))}
      >
        <p slot="description">${this.note ?? message(copy.toUseItAgainAddNewKey)}</p>
        <caffold-settings-alert ?hidden=${!this.failure}>${this.failure}</caffold-settings-alert>

        <button
          slot="actions"
          type="button"
          class="action"
          value="cancel"
          ?disabled=${this.busy}
          ${this.hints.button({
            id: "cancel",
            label: cancel,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
        >${inlineIcon("X", "", "action-icon")}${cancel}</button>
        <button
          slot="actions"
          type="button"
          class="action"
          data-emphasis="danger"
          ?disabled=${this.busy}
          ${this.hints.button({
            id: "remove",
            label: remove,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          @click=${this.requestRemoval}
        >${inlineIcon("Trash2", "", "action-icon")}${remove}</button>
      </caffold-form-dialog>
    `;
  }

  show({ opener }: { opener?: HTMLElement }) {
    this.performUpdate();
    this.dialog.value?.show({ opener });
  }

  close({ focusOpener = true } = {}) {
    this.dialog.value?.close(undefined, { focusOpener });
  }

  keyboardNavigationContexts() {
    return (
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
      }) ?? []
    );
  }

  private requestRemoval() {
    this.dispatchEvent(
      new CustomEvent<SettingsKeyRemoveDetail>(SETTINGS_KEY_REMOVE_EVENT, {
        bubbles: true,
        composed: true,
        detail: { provider: this.provider },
      }),
    );
  }

  private refuseWhileBusy(event: Event) {
    if (this.busy) event.preventDefault();
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:settings-key-remove": CustomEvent<SettingsKeyRemoveDetail>;
  }

  interface HTMLElementTagNameMap {
    "caffold-settings-key-removal-dialog": CaffoldSettingsKeyRemovalDialog;
  }
}
