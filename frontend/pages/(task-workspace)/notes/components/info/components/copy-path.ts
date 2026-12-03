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
import { copy } from "./copy-path.locale.js";

import styles from "./copy-path.css.js";

const COPY_FEEDBACK_DURATION_MS = 1_800;

type CopyState = "idle" | "copying" | "copied" | "failed";

// Copy path in the Note details popover. It puts the names of the directories
// that hold the Note, the Note's own name, and its id on the clipboard, so a
// person can tell an agent exactly which Note they mean.
@customElement("caffold-notes-info-copy-path")
export class CaffoldNotesInfoCopyPath extends CaffoldElement {
  @property({ attribute: false })
  accessor note: Note | null = null;
  @state()
  accessor copyState: CopyState = "idle";

  static override styles = styles;

  private path = "";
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

  // A copy in flight is of the earlier path, so its outcome is not this one's.
  override willUpdate(changed: PropertyValues<this>) {
    if (!changed.has("note")) {
      return;
    }
    const path = this.note ? copiedPath(this.note) : "";
    if (path !== this.path) {
      this.path = path;
      this.invalidatePendingCopy();
    }
  }

  override render() {
    const feedback = copyFeedback(this.copyState);
    return html`
      <button
        ${this.hints.button({
          id: "copy-path",
          label: feedback || message(copy.action),
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          anchor: () => this.icon.value,
          badgeAt: "center",
          when: Boolean(this.path) && this.copyState !== "copying",
        })}
        type="button"
        class="notes-info-copy-path-button"
        aria-disabled=${this.copyState === "copying"}
        data-copy-state=${this.copyState}
        @click=${this.copy}
      >
        <span
          ${drawn(this.icon)}
          class="notes-info-copy-path-icon"
          aria-hidden="true"
        >${inlineIcon(
          copyIcon(this.copyState),
          "",
          "notes-info-copy-path-svg",
        )}</span>
        <span class="notes-info-copy-path-label">${feedback || message(copy.action)}</span>
        <span class="notes-info-copy-path-description"
          >${message(copy.description)}</span
        >
      </button>
      <span
        class="notes-info-copy-path-status sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >${feedback}</span>
    `;
  }

  async copy() {
    if (!this.path || this.copyState === "copying") {
      return;
    }

    this.clearFeedback();
    const generation = this.generation;
    this.copyState = "copying";
    try {
      await navigator.clipboard.writeText(this.path);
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

// The names are joined the way the line under the Note header joins the
// directories. The id is what an agent's Notes tools read the Note by, and it
// tells apart Notes that share a name.
function copiedPath(note: Note) {
  const names = [
    ...(note.location ?? []).map((directory) => directory.name),
    note.name,
  ];
  return `${names.join(" / ")} (note id: ${note.id})`;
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
    "caffold-notes-info-copy-path": CaffoldNotesInfoCopyPath;
  }
}
