import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  ServerIdentityController,
  serverIconUrl,
} from "#app/server-identity.js";

import styles from "./server-mark.css.js";

/**
 * This host's meerkat in the icon chosen under Settings → Name & Icon, cut
 * to the part the picture draws. The owner sizes it by its height and shows
 * it; it is decoration, so assistive technology passes over it.
 */
@customElement("caffold-server-mark")
export class CaffoldServerMark extends CaffoldElement {
  static override styles = styles;

  private readonly server = new ServerIdentityController(this);

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("aria-hidden", "true");
  }

  override render() {
    return html`<img
      src=${serverIconUrl(this.server.identity.icon, "caffold.png")}
      alt=""
    />`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-server-mark": CaffoldServerMark;
  }
}
