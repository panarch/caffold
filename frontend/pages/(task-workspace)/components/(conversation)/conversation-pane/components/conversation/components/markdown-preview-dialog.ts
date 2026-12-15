import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { ACTION_HINT_ACTION } from "#app/action-hints.js";
import { message } from "#app/localization.js";
import { emptyScrollSurfaceScope } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./markdown-preview-dialog.locale.js";
import "#components/markdown-preview.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { CaffoldMarkdownPreview } from "#components/markdown-preview.js";
import "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { MarkdownPreviewRequest } from "./code-block.js";

import styles from "./markdown-preview-dialog.css.js";

/**
 * Markdown an agent wrote, drawn over the Task screen. The dialog belongs to
 * one Task and closes when another Task opens.
 */
@customElement("caffold-markdown-preview-dialog")
export class CaffoldMarkdownPreviewDialog extends CaffoldElement {
  @property({ attribute: false })
  accessor taskId = "";

  static override styles = styles;

  private readonly content = new DrawnRef<CaffoldContentDialog>(this);
  private readonly preview = new DrawnRef<CaffoldMarkdownPreview>(this);

  openMarkdown({ markdown, opener }: MarkdownPreviewRequest = {}) {
    this.preview.value?.setMarkdown(markdown, { scroll: { top: 0, left: 0 } });
    this.content.value?.show({ opener });
  }

  // Leaving the Task does not return focus to a conversation that is no
  // longer the one in front of the user.
  dismiss() {
    this.content.value?.close(undefined, { focusOpener: false });
  }

  keyboardNavigationContexts() {
    return (
      this.content.value?.keyboardNavigationContexts({
        actionHints: (pull) =>
          this.preview.value?.actionHintScope({
            ...pull,
            scopeId: `${pull.scopeId}:preview`,
            actions: { link: ACTION_HINT_ACTION.LINK_OPEN },
          }),
        scroll: (pull) =>
          this.preview.value?.scrollSurfaceScope({
            ...pull,
            scopeId: `${pull.scopeId}:preview`,
            label: message(copy.markdownPreview),
          }) ?? emptyScrollSurfaceScope(),
      }) ?? []
    );
  }

  override render() {
    return html`<caffold-content-dialog
      ${drawn(this.content)}
      .heading=${message(copy.markdownPreview)}
      .closeLabel=${message(copy.closeMarkdownPreview)}
      .keyboardId=${
        this.taskId
          ? `task-markdown-preview:${encodeURIComponent(this.taskId)}`
          : "task-markdown-preview"
      }
    >
      <caffold-markdown-preview
        ${drawn(this.preview)}
        @caffold:markdown-follow-link=${this.dismiss}
      ></caffold-markdown-preview>
    </caffold-content-dialog>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-markdown-preview-dialog": CaffoldMarkdownPreviewDialog;
  }
}
