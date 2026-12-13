import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./password-dialog.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./password-dialog.css.js";

@customElement("caffold-browser-password-dialog")
export class CaffoldBrowserPasswordDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".action"),
    scopedStyle(compactButton, ".icon-button"),
    scopedStyle(actionIcon, ".icon"),
    styles,
  ];

  @property({ attribute: false }) accessor heading = "";
  @property({ attribute: false }) accessor origin = "";
  @property({ type: Boolean }) accessor keypad = false;
  @property({ type: Boolean }) accessor busy = false;
  @property({ type: Boolean }) accessor unconfirmed = false;

  @state() private accessor passwordVisible = false;

  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);
  private readonly field = new DrawnRef<HTMLInputElement>(this);
  private readonly laterButton = new DrawnRef<HTMLButtonElement>(this);
  private readonly hints = new ActionHints(this);

  override render() {
    const toggleLabel = message(this.passwordVisible ? copy.hide : copy.show);

    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        divided
        .heading=${this.heading}
        .busy=${this.busy}
        keyboardId="browser-password"
        @close=${this.clearField}
      >
        <span slot="description" dir="ltr">${this.origin}</span>

        <form id="password-form" @submit=${this.handleSubmit} autocomplete="off">
          <label for="password">${message(copy.password)}</label>
          <div class="field">
            <input
              id="password"
              ${drawn(this.field)}
              ${this.hints.textbox({
                id: "value",
                label: this.heading,
                action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS,
              })}
              type=${this.passwordVisible ? "text" : "password"}
              inputmode=${this.keypad ? "numeric" : "text"}
              maxlength=${this.keypad ? 32 : 4096}
              pattern=${this.keypad ? "[0-9]+" : nothing}
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
              required
              autofocus
            >

            <button
              type="button"
              class="icon-button"
              aria-label=${toggleLabel}
              title=${toggleLabel}
              ${this.action("show", toggleLabel)}
              @click=${() => {
                this.passwordVisible = !this.passwordVisible;
              }}
            >
              ${inlineIcon(this.passwordVisible ? "EyeOff" : "Eye", "", "icon")}
            </button>
          </div>

          ${this.unconfirmed ? html`<p role="status">${message(copy.inputUnconfirmed)}</p>` : nothing}
        </form>

        <button
          type="button"
          slot="actions"
          class="action"
          value="later"
          ${drawn(this.laterButton)}
          ${this.action("later", message(copy.later))}
        >${message(copy.later)}</button>
        <button
          type="submit"
          form="password-form"
          slot="actions"
          class="action"
          data-emphasis="primary"
          ?disabled=${this.busy || this.unconfirmed}
          ${this.action("submit", message(copy.submit))}
        >${message(copy.submit)}</button>
      </caffold-form-dialog>`;
  }

  show(opener?: HTMLElement) {
    this.clearField();
    this.dialog.value?.show({ opener });
  }

  close({ focusOpener = true } = {}) {
    this.clearField();
    this.dialog.value?.close(undefined, { focusOpener });
  }

  takePassword() {
    const password = this.field.value?.value;
    this.clearField();
    return password;
  }

  keyboardNavigationContexts() {
    return (
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
        editing: {
          escapeTarget: (editable) =>
            editable === this.field.value
              ? (this.laterButton.value ?? null)
              : null,
        },
      }) ?? []
    );
  }

  private action(id: string, label: string) {
    return this.hints.button({
      id,
      label,
      action: ACTION_HINT_ACTION.DIALOG_BUTTON,
    });
  }

  private handleSubmit(event: SubmitEvent) {
    event.preventDefault();
    // The page takes the password directly. The event carries no input.
    this.dispatchEvent(new Event("caffold:browser-password-submit"));
  }

  private clearField() {
    const field = this.field.value;
    if (field) field.value = "";
    this.passwordVisible = false;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-browser-password-dialog": CaffoldBrowserPasswordDialog;
  }
}
