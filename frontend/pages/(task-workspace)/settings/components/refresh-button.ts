import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./refresh-button.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./refresh-button.css.js";

export const SETTINGS_REFRESH_INTENT_EVENT = "caffold:settings-refresh-intent";

const LABEL = copy.refresh;

/**
 * The Refresh action beside a Settings page description. The page says when
 * its report is being read and decides what a Refresh request does.
 */
@customElement("caffold-settings-refresh-button")
export class CaffoldSettingsRefreshButton extends CaffoldElement {
  static override styles = [
    scopedStyle(
      busySpin,
      "button.is-refreshing > span > .settings-button-icon",
    ),
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

  // While refreshing, the action is disabled and its icon turns.
  @property({ attribute: false })
  accessor refreshing = false;
  @property({ attribute: false })
  accessor disabled = false;

  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints = new ActionHints(this);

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
    return html`
      <button
        ${this.hints.button({
          id: "refresh",
          label: message(LABEL),
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        })}
        type="button"
        class=${this.refreshing ? "settings-button is-refreshing" : "settings-button"}
        ?disabled=${this.refreshing || this.disabled}
        @click=${this.requestRefresh}
      >
        <span data-settings-icon="refresh">${inlineIcon(
          "RefreshCw",
          "",
          "settings-button-icon",
        )}</span>
        <span>${message(LABEL)}</span>
      </button>
    `;
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  private requestRefresh() {
    this.dispatchEvent(
      new CustomEvent(SETTINGS_REFRESH_INTENT_EVENT, { bubbles: true }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-refresh-button": CaffoldSettingsRefreshButton;
  }
}
