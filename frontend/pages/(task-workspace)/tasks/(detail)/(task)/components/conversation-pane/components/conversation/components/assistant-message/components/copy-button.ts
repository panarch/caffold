import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy as localeCopy } from "./copy-button.locale.js";

import styles from "./copy-button.css.js";

const COPY_FEEDBACK_DURATION_MS = 1_800;

type CopyState = "idle" | "copying" | "copied" | "failed";

/**
 * Copy, for the one message that mounts it.
 *
 * The message hands over the text to place on the clipboard and nothing else.
 * The control, the outcome it reports, and the timer that clears that outcome
 * live here, so a message redrawing its Markdown cannot disturb a copy in
 * flight, and text arriving for a different message retires one.
 */
@customElement("caffold-task-assistant-message-copy-button")
export class CaffoldTaskAssistantMessageCopyButton extends CaffoldElement {
  @property({ attribute: false })
  accessor text = "";
  @state()
  accessor copyState: CopyState = "idle";

  static override styles = styles;

  private generation = 0;
  private feedbackTimer: number | undefined;
  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this],
  });

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
    this.invalidatePendingCopy();
  }

  // A copy in flight is of the earlier text, so its outcome is not this one's.
  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("text")) {
      this.invalidatePendingCopy();
    }
  }

  override render() {
    const presentation = copyPresentation(this.copyState);
    return html`
      <button
        ${this.hints.button({
          id: "copy",
          label: presentation.actionLabel,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          when: this.copyState !== "copying",
        })}
        type="button"
        class="task-assistant-message-copy"
        data-message-action="copy"
        aria-disabled=${this.copyState === "copying"}
        data-copy-state=${this.copyState}
        aria-label=${presentation.actionLabel}
        title=${presentation.actionLabel}
        @click=${this.copy}
      >
        <span class="task-assistant-message-copy-icon">${inlineIcon(
          copyIcon(this.copyState),
          "",
          "task-assistant-message-copy-icon-svg",
        )}</span>
      </button>
      <span
        class="task-assistant-message-copy-status"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-feedback=${presentation.tone || nothing}
      >${presentation.feedback}</span>
    `;
  }

  async copy() {
    if (!this.text || this.copyState === "copying") {
      return;
    }

    this.clearFeedback();
    const generation = this.generation;
    this.copyState = "copying";
    try {
      await navigator.clipboard.writeText(this.text);
      if (!this.acceptsCompletion(generation)) {
        return;
      }
      this.copyState = "copied";
    } catch {
      if (!this.acceptsCompletion(generation)) {
        return;
      }
      this.copyState = "failed";
    }
    this.feedbackTimer = window.setTimeout(() => {
      if (!this.acceptsCompletion(generation)) {
        return;
      }
      this.feedbackTimer = undefined;
      this.copyState = "idle";
    }, COPY_FEEDBACK_DURATION_MS);
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  private acceptsCompletion(generation: number) {
    return this.generation === generation && this.isConnected;
  }

  private invalidatePendingCopy() {
    this.generation += 1;
    this.clearFeedback();
    this.copyState = "idle";
  }

  private clearFeedback() {
    window.clearTimeout(this.feedbackTimer);
    this.feedbackTimer = undefined;
  }
}

function copyPresentation(state: CopyState) {
  if (state === "copying") {
    return {
      actionLabel: message(localeCopy.copyingMessage),
      feedback: "",
      tone: "",
    };
  }
  if (state === "copied") {
    return {
      actionLabel: message(localeCopy.copied),
      feedback: message(localeCopy.copied),
      tone: "success",
    };
  }
  if (state === "failed") {
    return {
      actionLabel: message(localeCopy.copyFailedRetryCopyMessage),
      feedback: message(localeCopy.copyFailedRetry),
      tone: "danger",
    };
  }
  return {
    actionLabel: message(localeCopy.copyMessage),
    feedback: "",
    tone: "",
  };
}

function copyIcon(state: CopyState) {
  if (state === "copied") {
    return message(localeCopy.check);
  }
  if (state === "failed") {
    return "TriangleAlert";
  }
  return message(localeCopy.copy);
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-assistant-message-copy-button": CaffoldTaskAssistantMessageCopyButton;
  }
}
