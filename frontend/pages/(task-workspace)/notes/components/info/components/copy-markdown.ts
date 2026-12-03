import { html, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import type { Note } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./copy-markdown.locale.js";

import styles from "./copy-markdown.css.js";

const COPY_FEEDBACK_DURATION_MS = 1_800;

type CopyState = "idle" | "copying" | "copied" | "failed";

// Copy Markdown in the Note details popover. It puts the Note's content on the
// clipboard as the Markdown an agent wrote, and is off for an empty Note.
@customElement("caffold-notes-info-copy-markdown")
export class CaffoldNotesInfoCopyMarkdown extends CaffoldElement {
  @property({ attribute: false })
  accessor note: Note | null = null;
  @state()
  accessor copyState: CopyState = "idle";

  static override styles = styles;

  private markdown = "";
  private generation = 0;
  private feedbackTimer: number | undefined;
  private readonly icon = new DrawnRef<HTMLSpanElement>(this);
  private readonly hints = new ActionHints(this);
  private readonly iconsReady = () => this.requestUpdate();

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

  // A copy in flight is of the earlier content, so its outcome is not this
  // one's.
  override willUpdate(changed: PropertyValues<this>) {
    if (!changed.has("note")) {
      return;
    }
    const markdown = `${this.note?.content ?? ""}`;
    if (markdown !== this.markdown) {
      this.markdown = markdown;
      this.invalidatePendingCopy();
    }
  }

  override render() {
    const feedback = copyFeedback(this.copyState);
    return html`
      <button
        ${this.hints.button({
          id: "copy-markdown",
          label: feedback || message(copy.action),
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          anchor: () => this.icon.value,
          badgeAt: "center",
          when: this.copyState !== "copying",
        })}
        type="button"
        class="notes-info-copy-markdown-button"
        ?disabled=${!this.note?.content}
        aria-disabled=${this.copyState === "copying"}
        data-copy-state=${this.copyState}
        @click=${this.copy}
      >
        <span
          ${drawn(this.icon)}
          class="notes-info-copy-markdown-icon"
          aria-hidden="true"
        >${inlineIcon(
          copyIcon(this.copyState),
          "",
          "notes-info-copy-markdown-svg",
        )}</span>
        <span class="notes-info-copy-markdown-label">${feedback || message(copy.action)}</span>
        <span class="notes-info-copy-markdown-description"
          >${message(copy.description)}</span
        >
      </button>
      <span
        class="notes-info-copy-markdown-status sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >${feedback}</span>
    `;
  }

  async copy() {
    if (!this.markdown || this.copyState === "copying") {
      return;
    }

    this.clearFeedback();
    const generation = this.generation;
    this.copyState = "copying";
    try {
      await navigator.clipboard.writeText(this.markdown);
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

function copyIcon(state: CopyState) {
  if (state === "copied") {
    return "Check";
  }
  if (state === "failed") {
    return "TriangleAlert";
  }
  return "Copy";
}

function copyFeedback(state: CopyState) {
  if (state === "copied") {
    return message(copy.copied);
  }
  if (state === "failed") {
    return message(copy.failed);
  }
  return "";
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-notes-info-copy-markdown": CaffoldNotesInfoCopyMarkdown;
  }
}
