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
import { copy } from "./key-dialog.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./key-dialog.css.js";

export const SETTINGS_KEY_SAVE_EVENT = "caffold:settings-key-save";

export interface SettingsKeySaveDetail {
  provider: string;
}

/**
 * Asks for one provider's API key. The list draws it only while it is open, so
 * what was typed goes when it closes. Its save event carries no key: the page
 * takes that from `key`.
 */
@customElement("caffold-settings-key-dialog")
export class CaffoldSettingsKeyDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".action"),
    scopedStyle(actionIcon, ".action-icon"),
    styles,
  ];

  @property({ attribute: false })
  accessor provider = "";
  @property({ attribute: false })
  accessor name = "";
  // A key is saved, so the one typed replaces it.
  @property({ attribute: false })
  accessor saved = false;
  // What to know before typing a key, a paragraph each.
  @property({ attribute: false })
  accessor notes: readonly string[] = [];
  @property({ attribute: false })
  accessor busy = false;
  // Why the last key was not saved, or was saved and could not be used.
  @property({ attribute: false })
  accessor failure = "";

  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);
  private readonly field = new DrawnRef<HTMLInputElement>(this);
  private readonly hints = new ActionHints(this);

  get key() {
    return this.field.value?.value ?? "";
  }

  override render() {
    const label = message(this.saved ? copy.newAPIKey : copy.aPIKey);
    const save = message(this.saved ? copy.replace : copy.save);
    // After a failure a saved key stays, so there is nothing to cancel.
    const leave = message(
      this.saved && this.failure ? copy.close : copy.cancel,
    );

    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        divided
        .heading=${message(copy.nameAPIKey, { name: directionalValue(this.name) })}
        .busy=${this.busy}
        .keyboardId=${"settings-key"}
        @cancel=${this.refuseWhileBusy}
        @close=${() => this.dispatchEvent(new Event("close"))}
      >
        ${this.notes.map((note) => html`<p slot="description">${note}</p>`)}

        <form id="key-form" autocomplete="off" @submit=${this.requestSave}>
          <label for="key">${label}</label>
          <input
            ${drawn(this.field)}
            ${this.hints.textbox({
              id: "key",
              label,
              action: ACTION_HINT_ACTION.DIALOG_TEXTBOX_FOCUS,
            })}
            id="key"
            type="password"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            required
            autofocus
            ?readonly=${this.busy}
          >
          <caffold-settings-alert ?hidden=${!this.failure}>${this.failure}</caffold-settings-alert>
        </form>

        <button
          slot="actions"
          type="button"
          class="action"
          value="cancel"
          ?disabled=${this.busy}
          ${this.hints.button({
            id: "cancel",
            label: leave,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
        >${inlineIcon("X", "", "action-icon")}${leave}</button>
        <button
          slot="actions"
          type="submit"
          form="key-form"
          class="action"
          data-emphasis="primary"
          ?disabled=${this.busy}
          ${this.hints.button({
            id: "save",
            label: save,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
        >${inlineIcon("Save", "", "action-icon")}${save}</button>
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

  clear() {
    const field = this.field.value;
    if (field) field.value = "";
  }

  keyboardNavigationContexts() {
    return (
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
      }) ?? []
    );
  }

  private requestSave(event: Event) {
    event.preventDefault();
    this.dispatchEvent(
      new CustomEvent<SettingsKeySaveDetail>(SETTINGS_KEY_SAVE_EVENT, {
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
    "caffold:settings-key-save": CustomEvent<SettingsKeySaveDetail>;
  }

  interface HTMLElementTagNameMap {
    "caffold-settings-key-dialog": CaffoldSettingsKeyDialog;
  }
}
