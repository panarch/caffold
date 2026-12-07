import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { CaffoldElement } from "#app/caffold-element.js";

import styles from "./alert.css.js";

/**
 * Why a Settings change, action, or read failed. The page gives the message as
 * the element's content, places it, and hides it while there is nothing to say.
 */
@customElement("caffold-settings-alert")
export class CaffoldSettingsAlert extends CaffoldElement {
  static override styles = styles;

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "alert");
  }

  override render() {
    return html`<slot></slot>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-alert": CaffoldSettingsAlert;
  }
}
