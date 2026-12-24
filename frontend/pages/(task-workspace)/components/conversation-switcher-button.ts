import { html } from "lit";
import { customElement } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./conversation-switcher-button.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./conversation-switcher-button.css.js";

export const CONVERSATION_SWITCHER_OPEN_EVENT =
  "caffold:conversation-switcher-open";

/** Switch conversation, as each navigator's header holds it. */
@customElement("caffold-conversation-switcher-button")
export class CaffoldConversationSwitcherButton extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".switcher-button"),
    scopedStyle(actionIcon, ".icon"),
    styles,
  ];

  private readonly hints = new ActionHints(this);

  override render() {
    const label = message(copy.switchConversation);
    return html`<button
      ${this.hints.button({
        id: "switcher:open",
        label,
        action: ACTION_HINT_ACTION.CONVERSATION_SWITCHER_OPEN,
      })}
      type="button"
      class="switcher-button"
      aria-label=${label}
      title=${label}
      @click=${this.open}
    >${inlineIcon("History", "", "icon")}</button>`;
  }

  actionHintScope(pull: ActionHintPull) {
    return this.hints.scope(pull);
  }

  private open(event: Event) {
    event.stopPropagation();
    this.dispatchEvent(
      new Event(CONVERSATION_SWITCHER_OPEN_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-conversation-switcher-button": CaffoldConversationSwitcherButton;
  }
}
