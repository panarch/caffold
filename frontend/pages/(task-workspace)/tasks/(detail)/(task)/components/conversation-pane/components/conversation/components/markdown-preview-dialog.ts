import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import { copy } from "./markdown-preview-dialog.locale.js";
import "#app/keyboard-navigation/components/presentation.js";
import { emptyScrollSurfaceScope } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import "#components/markdown-preview.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { CaffoldMarkdownPreview } from "#components/markdown-preview.js";
import type { MarkdownPreviewRequest } from "./code-block.js";

import styles from "./markdown-preview-dialog.css.js";

/**
 * Markdown an agent wrote, drawn over the Task screen. The dialog belongs to
 * one Task and closes when another Task opens.
 */
@customElement("caffold-task-markdown-preview-dialog")
export class CaffoldTaskMarkdownPreviewDialog extends CaffoldElement {
  @property({ attribute: false })
  accessor threadId = "";

  static override styles = styles;

  private opener: HTMLElement | null = null;
  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly dialog = new DrawnRef<HTMLDialogElement>(this);
  private readonly preview = new DrawnRef<CaffoldMarkdownPreview>(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
  }

  openMarkdown({ markdown, opener }: MarkdownPreviewRequest = {}) {
    this.opener = opener instanceof HTMLElement ? opener : null;
    this.preview.value?.setMarkdown(markdown, { scroll: { top: 0, left: 0 } });
    const dialog = this.dialog.value;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  }

  // Leaving the Task does not return focus to a conversation that is no
  // longer the one in front of the user.
  dismiss() {
    this.opener = null;
    const dialog = this.dialog.value;
    if (dialog?.open) {
      dialog.close();
    }
  }

  keyboardNavigationContexts() {
    return this.keyboard.contexts({
      actionHints: (pull) =>
        mergeActionHintScopes(
          this.hints.scope(pull),
          this.preview.value?.actionHintScope({
            ...pull,
            scopeId: `${pull.scopeId}:preview`,
            actions: { link: ACTION_HINT_ACTION.LINK_OPEN },
          }),
        ),
      scroll: (pull) =>
        this.preview.value?.scrollSurfaceScope({
          ...pull,
          scopeId: `${pull.scopeId}:preview`,
          label: message(copy.markdownPreview),
        }) ?? emptyScrollSurfaceScope(),
    });
  }

  override render() {
    const closeLabel = message(copy.closeMarkdownPreview);
    const closeIcon = inlineIcon(
      "X",
      closeLabel,
      "task-markdown-preview-close-icon",
    );
    return html`<dialog
      ${drawn(this.dialog)}
      ${this.keyboard.modal({
        id: this.threadId
          ? `task-markdown-preview:${encodeURIComponent(this.threadId)}`
          : "task-markdown-preview",
      })}
      closedby="any"
      aria-labelledby="task-markdown-preview-title"
      @close=${this.handleClose}
    >
      <article class="task-markdown-preview-card">
        <header class="task-markdown-preview-header">
          <h2
            id="task-markdown-preview-title"
            class="task-markdown-preview-title"
          >${message(copy.markdownPreview)}</h2>
          <form method="dialog" class="task-markdown-preview-close-form">
            <button
              ${this.hints.button({
                id: "close",
                label: closeLabel,
                action: ACTION_HINT_ACTION.DIALOG_BUTTON,
              })}
              type="submit"
              class="task-markdown-preview-close"
              aria-label=${closeLabel}
              title=${closeLabel}
            >${closeIcon}</button>
          </form>
        </header>
        <caffold-markdown-preview
          ${drawn(this.preview)}
        ></caffold-markdown-preview>
      </article>
      <caffold-keyboard-navigation-presentation
        ${this.keyboard.presentation()}
      ></caffold-keyboard-navigation-presentation>
    </dialog>`;
  }

  private handleClose() {
    if (this.dialog.value?.open) {
      return;
    }
    const opener = this.opener;
    this.opener = null;
    if (opener?.isConnected) {
      opener.focus();
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-markdown-preview-dialog": CaffoldTaskMarkdownPreviewDialog;
  }
}
