import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  type ActionHintPull,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import "./detail-list.js";
import type {
  CaffoldSettingsDetailList,
  SettingsDetailRow,
} from "./detail-list.js";

import styles from "./action-card.css.js";

/**
 * A settings card about one thing with one action: a heading and description
 * beside the button, above the rows that report its state. The page gives the
 * description as a `<p>` and the button in the `action` slot, and keeps what
 * the button does. An action that needs a field goes under the description as
 * a form.
 */
@customElement("caffold-settings-action-card")
export class CaffoldSettingsActionCard extends CaffoldElement {
  static override styles = styles;

  @property() accessor heading = "";
  @property({ attribute: false })
  accessor rows: readonly SettingsDetailRow[] = [];

  private readonly list = new DrawnRef<CaffoldSettingsDetailList>(this);

  override render() {
    return html`
      <div class="summary">
        <div>
          <h3>${this.heading}</h3>
          <slot></slot>
        </div>
        <slot name="action"></slot>
      </div>
      ${
        this.rows.length
          ? html`<caffold-settings-detail-list
              ${drawn(this.list)}
              boxed
              .rows=${this.rows}
            ></caffold-settings-detail-list>`
          : nothing
      }
    `;
  }

  /** The rows' links. The button's hint belongs to the page that gives it. */
  actionHintScope(pull: ActionHintPull = {}) {
    return mergeActionHintScopes(this.list.value?.actionHintScope(pull));
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-action-card": CaffoldSettingsActionCard;
  }
}
