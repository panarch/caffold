import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { CaffoldElement } from "../caffold-element.js";
import { inlineIcon, warmIcons } from "./icons.js";

import styles from "./select.css.js";

/**
 * Draws the native select placed in it, with a chevron over its end: as a
 * bordered form field, or with `text` as text in a header, after the label
 * placed in its `label` slot. The select stays where its owner writes it, so
 * its options, value, label, Action Hint, and change handling stay there too.
 */
@customElement("caffold-select")
export class CaffoldSelect extends CaffoldElement {
  @property({ type: Boolean, reflect: true })
  accessor text = false;

  static override styles = styles;

  private readonly iconsReady = () => this.requestUpdate();

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
  }

  override render() {
    return html`<slot name="label"></slot><span class="select-field"
        ><slot></slot>${inlineIcon("ChevronDown", "", "select-chevron")}</span
      >`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-select": CaffoldSelect;
  }
}
