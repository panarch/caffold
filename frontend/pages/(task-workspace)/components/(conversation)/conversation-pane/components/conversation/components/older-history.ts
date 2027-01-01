import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { message } from "#app/localization.js";
import { copy } from "./older-history.locale.js";
import "#components/loading-text.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { inlineIcon } from "#components/icons.js";

import styles from "./older-history.css.js";

// `retry` says the request follows a failed one.
export interface OlderHistoryIntentDetail {
  taskId: string;
  retry: boolean;
}

// The row above a conversation's earliest message. The conversation supplies
// whether older messages exist and how reading them is going; this row owns
// its controls, and loading or retrying never starts a request here.
@customElement("caffold-older-history")
export class CaffoldOlderHistory extends CaffoldElement {
  @property({ attribute: false })
  accessor taskId = "";
  @property({ attribute: false })
  accessor hasOlder = false;
  @property({ attribute: false })
  accessor loading = false;
  // Why older messages could not be read, or `null` when nothing failed.
  @property({ attribute: false })
  accessor error: string | null = null;
  @property({ attribute: false })
  accessor active = true;

  static override styles = styles;

  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this],
  });

  override render() {
    if (this.empty) {
      return nothing;
    }
    return html`<div class="task-load-older">${
      this.error !== null
        ? html`<div class="task-history-error" role="alert">
            <span>${message(copy.olderMessagesAreTemporarilyUnavailable)}</span>
            <span class="task-older-history-error-message">${this.error}</span>
            ${
              this.hasOlder
                ? html`<button
                    ${this.hints.button({
                      id: "retry",
                      label: message(copy.retryLoadingOlderMessages),
                      action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                      when: this.active && !this.loading,
                    })}
                    type="button"
                    @click=${this.request}
                  >${inlineIcon("RefreshCw", "", "task-older-history-icon")}${message(copy.retryLoadingOlderMessages)}</button>`
                : nothing
            }
          </div>`
        : this.loading
          ? html`<caffold-loading-text
              class="task-older-history-loading"
            >${message(copy.loadingOlderMessages)}</caffold-loading-text>`
          : html`<button
              ${this.hints.button({
                id: "load",
                label: message(copy.loadOlderMessages),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                when: this.active && this.hasOlder,
              })}
              type="button"
              @click=${this.request}
            >${inlineIcon("ChevronUp", "", "task-older-history-icon")}${message(copy.loadOlderMessages)}</button>`
    }</div>`;
  }

  override updated() {
    const hidden = this.empty;
    if (this.hidden !== hidden) {
      this.hidden = hidden;
    }
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  private canRequest() {
    return (
      this.isConnected &&
      this.active &&
      !this.hidden &&
      Boolean(this.taskId) &&
      this.hasOlder &&
      !this.loading
    );
  }

  private request(event: Event) {
    if (!this.canRequest()) {
      return;
    }
    event.stopPropagation();
    this.dispatchEvent(
      new CustomEvent<OlderHistoryIntentDetail>(
        "caffold:older-history-intent",
        {
          bubbles: true,
          composed: true,
          detail: { taskId: this.taskId, retry: this.error !== null },
        },
      ),
    );
  }

  private get empty() {
    return (
      !this.taskId || (!this.hasOlder && !this.loading && this.error === null)
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-older-history": CaffoldOlderHistory;
  }

  interface HTMLElementEventMap {
    "caffold:older-history-intent": CustomEvent<OlderHistoryIntentDetail>;
  }
}
