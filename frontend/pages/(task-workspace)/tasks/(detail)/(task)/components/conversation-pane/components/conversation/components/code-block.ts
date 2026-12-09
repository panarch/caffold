import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import { formatJson } from "./code-block/formatted-json.js";
import { copy as localeCopy } from "./code-block.locale.js";

import styles from "./code-block.css.js";

const COPY_FEEDBACK_DURATION_MS = 1_800;
const MARKDOWN_FENCE_LABELS = new Set(["markdown", "md"]);
const PREVIEW_LABEL = localeCopy.previewMarkdown;
const MERMAID_PREVIEW_LABEL = localeCopy.previewMermaid;

type CopyState = "idle" | "copying" | "copied" | "failed";

// What a Markdown preview opens with: the Markdown, and the control focus
// returns to when the preview closes.
export interface MarkdownPreviewRequest {
  markdown?: string | null;
  opener?: Element | null;
}

// What a Mermaid preview opens with: the diagram's source, and the control
// focus returns to when the preview closes.
export interface MermaidPreviewRequest {
  source?: string | null;
  opener?: Element | null;
}

// A block of code on the Task screen, with its name and the actions on it: a
// fenced block of an agent's Markdown, or what a tool call took and returned
// and a command printed in their dialogs.
@customElement("caffold-task-code-block")
export class CaffoldTaskCodeBlock extends CaffoldElement {
  @property({ attribute: false })
  accessor text = "";
  @property({ attribute: false })
  accessor label = "";
  // Whether all of the text has come. A fence still open, or the output of a
  // command or call still running, has not.
  @property({ attribute: false })
  accessor complete = false;
  @state()
  private accessor copyState: CopyState = "idle";
  @state()
  private accessor wrapped = false;
  @state()
  private accessor formatsJson = true;

  static override styles = styles;

  // Wraps a change to the block's height so the conversation keeps its place.
  private preserveLayout: (mutation: () => void) => void = (mutation) =>
    mutation();
  private formattedJson: string | null = null;
  private savedScrollLeft = 0;
  private generation = 0;
  private feedbackTimer: number | undefined;
  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly pre = new DrawnRef<HTMLPreElement>(this);
  private readonly previewButton = new DrawnRef<HTMLButtonElement>(this);

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.invalidatePendingCopy();
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("text") || changed.has("complete")) {
      this.formattedJson = this.complete ? formatJson(this.text) : null;
    }
  }

  override render() {
    const copy = copyPresentation(this.copyState);
    const name = copy.feedback || this.label || message(localeCopy.plainText);
    const formatLabel = this.formatsJson
      ? message(localeCopy.stopFormattingJson)
      : message(localeCopy.formatJson);
    const wrapLabel = this.wrapped
      ? message(localeCopy.stopWrappingCodeLines)
      : message(localeCopy.wrapCodeLines);
    const language = this.label.toLowerCase();
    return html`
      <header class="code-block-header">
        <span
          class="code-block-label"
          title=${name}
          data-feedback=${copy.tone}
        >${name}</span>
        <span
          class="code-block-status"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >${copy.feedback}</span>
        <div class="code-block-actions">
          ${
            MARKDOWN_FENCE_LABELS.has(language)
              ? html`<button
                  ${drawn(this.previewButton)}
                  ${this.hints.button({
                    id: "preview",
                    label: message(PREVIEW_LABEL),
                    action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                  })}
                  type="button"
                  data-code-action="preview"
                  aria-label=${message(PREVIEW_LABEL)}
                  title=${message(PREVIEW_LABEL)}
                  @click=${this.requestPreview}
                >${actionIcon("Eye")}</button>`
              : language === "mermaid"
                ? html`<button
                    ${drawn(this.previewButton)}
                    ${this.hints.button({
                      id: "preview",
                      label: message(MERMAID_PREVIEW_LABEL),
                      action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                    })}
                    type="button"
                    data-code-action="preview"
                    aria-label=${message(MERMAID_PREVIEW_LABEL)}
                    title=${message(MERMAID_PREVIEW_LABEL)}
                    @click=${this.requestMermaidPreview}
                  >${actionIcon("Eye")}</button>`
                : nothing
          }
          ${
            this.formattedJson === null
              ? nothing
              : html`<button
                  ${this.hints.button({
                    id: "format",
                    label: formatLabel,
                    action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                  })}
                  type="button"
                  data-code-action="format"
                  aria-label=${formatLabel}
                  title=${formatLabel}
                  aria-pressed=${this.formatsJson}
                  @click=${this.toggleJsonFormat}
                >${actionIcon("Braces")}</button>`
          }
          <button
            ${this.hints.button({
              id: "wrap",
              label: wrapLabel,
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            })}
            type="button"
            data-code-action="wrap"
            aria-label=${wrapLabel}
            title=${wrapLabel}
            aria-pressed=${this.wrapped}
            @click=${this.toggleWrap}
          >${actionIcon("WrapText")}</button>
          <button
            ${this.hints.button({
              id: "copy",
              label: copy.actionLabel,
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              when: this.copyState !== "copying",
            })}
            type="button"
            data-code-action="copy"
            aria-label=${copy.actionLabel}
            title=${copy.actionLabel}
            aria-disabled=${this.copyState === "copying"}
            data-copy-state=${this.copyState}
            @click=${this.copyCode}
          >${actionIcon(copyIcon(this.copyState))}</button>
        </div>
      </header>
      <div
        ${this.surfaces.surface({
          id: "scroll",
          axes: ["horizontal"],
          scrollport: () => this.pre.value,
          clipRoots: () => [this, this.pre.value],
        })}
        class="code-block-content"
      ><pre ${drawn(this.pre)} dir="ltr"><code>${this.shownText}</code></pre></div>
    `;
  }

  // The Markdown reports its height as soon as it has placed its blocks, so a
  // block draws as it is handed its code.
  setContent(
    text: string,
    {
      label,
      complete,
      preserveLayout,
    }: {
      label: string;
      complete: boolean;
      preserveLayout: (mutation: () => void) => void;
    },
  ) {
    this.text = text;
    this.label = label;
    this.complete = complete;
    this.preserveLayout = preserveLayout;
    this.performUpdate();
  }

  override firstUpdated() {
    this.dataset.codeWrap = "off";
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  scrollSurfaceScope({
    label = message(localeCopy.codeBlock),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, label });
  }

  private requestPreview() {
    const opener = this.previewButton.value;
    if (!opener) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<MarkdownPreviewRequest>(
        "caffold:task-markdown-preview-intent",
        {
          bubbles: true,
          composed: true,
          detail: { markdown: this.text, opener },
        },
      ),
    );
  }

  private requestMermaidPreview() {
    const opener = this.previewButton.value;
    if (!opener) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<MermaidPreviewRequest>(
        "caffold:task-mermaid-preview-intent",
        {
          bubbles: true,
          composed: true,
          detail: { source: this.text, opener },
        },
      ),
    );
  }

  // What the block shows and Copy takes.
  private get shownText() {
    return this.formatsJson ? (this.formattedJson ?? this.text) : this.text;
  }

  // The text changes the block's height, so it draws at once inside the
  // conversation's keeping of its place.
  private toggleJsonFormat() {
    this.preserveLayout(() => {
      this.formatsJson = !this.formatsJson;
      this.performUpdate();
    });
  }

  // The wrapped lines change the block's height at once, inside the
  // conversation's keeping of its place; the button follows when it draws.
  private toggleWrap() {
    const pre = this.pre.value;
    if (!pre) {
      return;
    }
    const wrapped = this.wrapped;
    this.preserveLayout(() => {
      if (wrapped) {
        this.dataset.codeWrap = "off";
        pre.scrollLeft = this.savedScrollLeft;
      } else {
        this.savedScrollLeft = pre.scrollLeft;
        this.dataset.codeWrap = "on";
      }
    });
    this.wrapped = !wrapped;
  }

  private async copyCode() {
    const text = this.shownText;
    if (this.copyState === "copying") {
      return;
    }

    this.clearFeedback();
    const generation = this.generation;
    this.copyState = "copying";
    try {
      await navigator.clipboard.writeText(text);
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

function actionIcon(name: string) {
  return html`<span class="code-block-action-icon">${inlineIcon(
    name,
    "",
    "code-block-action-icon-svg",
  )}</span>`;
}

function copyPresentation(state: CopyState) {
  if (state === "copying") {
    return {
      actionLabel: message(localeCopy.copyingCode),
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
      actionLabel: message(localeCopy.copyFailedRetryCopyCode),
      feedback: message(localeCopy.copyFailedRetry),
      tone: "danger",
    };
  }
  return { actionLabel: message(localeCopy.copyCode), feedback: "", tone: "" };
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

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-code-block": CaffoldTaskCodeBlock;
  }

  interface HTMLElementEventMap {
    "caffold:task-markdown-preview-intent": CustomEvent<MarkdownPreviewRequest>;
    "caffold:task-mermaid-preview-intent": CustomEvent<MermaidPreviewRequest>;
  }
}
