import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { message } from "#app/localization.js";
import { emptyScrollSurfaceScope } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./mermaid-preview-dialog.locale.js";
import "./mermaid-preview-dialog/components/mermaid-diagram.js";
import { CaffoldElement } from "#app/caffold-element.js";
import "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { MermaidPreviewRequest } from "./code-block.js";
import type { CaffoldMermaidDiagram } from "./mermaid-preview-dialog/components/mermaid-diagram.js";

import styles from "./mermaid-preview-dialog.css.js";

/**
 * A Mermaid diagram an agent wrote, drawn over the Task screen. The dialog
 * belongs to one Task and closes when another Task opens.
 */
@customElement("caffold-mermaid-preview-dialog")
export class CaffoldMermaidPreviewDialog extends CaffoldElement {
  @property({ attribute: false })
  accessor threadId = "";

  static override styles = styles;

  private readonly content = new DrawnRef<CaffoldContentDialog>(this);
  private readonly diagram = new DrawnRef<CaffoldMermaidDiagram>(this);

  openMermaid({ source, opener }: MermaidPreviewRequest = {}) {
    const diagram = this.diagram.value;
    if (diagram) {
      diagram.source = `${source ?? ""}`;
      diagram.active = true;
    }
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
          this.diagram.value?.actionHintScope({
            ...pull,
            scopeId: `${pull.scopeId}:diagram`,
          }),
        scroll: (pull) =>
          this.diagram.value?.scrollSurfaceScope({
            ...pull,
            scopeId: `${pull.scopeId}:diagram`,
            label: message(copy.mermaidPreview),
          }) ?? emptyScrollSurfaceScope(),
      }) ?? []
    );
  }

  override render() {
    return html`<caffold-content-dialog
      ${drawn(this.content)}
      .heading=${message(copy.mermaidPreview)}
      .closeLabel=${message(copy.closeMermaidPreview)}
      .keyboardId=${
        this.threadId
          ? `task-mermaid-preview:${encodeURIComponent(this.threadId)}`
          : "task-mermaid-preview"
      }
      @close=${this.handleClose}
    >
      <caffold-mermaid-diagram
        ${drawn(this.diagram)}
      ></caffold-mermaid-diagram>
    </caffold-content-dialog>`;
  }

  private handleClose() {
    const diagram = this.diagram.value;
    if (diagram) {
      diagram.active = false;
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-mermaid-preview-dialog": CaffoldMermaidPreviewDialog;
  }
}
