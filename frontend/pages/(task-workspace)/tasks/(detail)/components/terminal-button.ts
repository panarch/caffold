import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./terminal-button.locale.js";

import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./terminal-button.css.js";

export interface TaskDetailTerminalIntentDetail {
  type: "toggle";
}

export const TERMINAL_BUTTON_INTENT_EVENT =
  "caffold:task-detail-terminal-intent";

// The Detail header's terminal toggle. It only reports the press; the Detail
// layout decides whether that enters the terminal or returns from it.
@customElement("caffold-task-detail-terminal")
export class CaffoldTaskDetailTerminal extends CaffoldElement {
  @state()
  private accessor available = false;
  @state()
  private accessor pressed = false;

  static override styles = [
    scopedStyle(compactIconButton, ".task-terminal-button"),
    styles,
  ];

  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints = new ActionHints(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
  }

  setSnapshot({
    available = false,
    pressed = false,
  }: {
    available?: boolean;
    pressed?: boolean;
  } = {}) {
    this.available = Boolean(available);
    this.pressed = Boolean(pressed);
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  override render() {
    return html`<button
      ${this.hints.button({
        id: "terminal",
        label: this.pressed
          ? message(copy.leaveTerminal)
          : message(copy.openTerminal),
        action: ACTION_HINT_ACTION.TERMINAL_OPEN,
      })}
      type="button"
      class="task-terminal-button"
      aria-label=${message(copy.terminal)}
      aria-pressed=${this.pressed ? "true" : "false"}
      title=${
        this.available
          ? message(copy.terminalCtrl)
          : message(copy.terminalOpensOnceTaskHasLoaded)
      }
      ?disabled=${!this.available}
      @click=${this.toggle}
    >${inlineIcon(
      "SquareTerminal",
      message(copy.terminal),
      "task-terminal-icon",
    )}</button>`;
  }

  private toggle() {
    this.dispatchEvent(
      new CustomEvent<TaskDetailTerminalIntentDetail>(
        TERMINAL_BUTTON_INTENT_EVENT,
        {
          bubbles: true,
          composed: true,
          detail: { type: "toggle" },
        },
      ),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-detail-terminal": CaffoldTaskDetailTerminal;
  }

  interface HTMLElementEventMap {
    [TERMINAL_BUTTON_INTENT_EVENT]: CustomEvent<TaskDetailTerminalIntentDetail>;
  }
}
