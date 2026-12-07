import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { CaffoldElement } from "#app/caffold-element.js";

import styles from "./note.css.js";

/**
 * A Settings notice that explains a state without reporting a failure. The page
 * gives its content, lays out anything beside the text, places it, and hides it
 * while there is nothing to say.
 */
@customElement("caffold-settings-note")
export class CaffoldSettingsNote extends CaffoldElement {
  static override styles = styles;

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "note");
  }

  override render() {
    return html`<slot></slot>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-note": CaffoldSettingsNote;
  }
}
