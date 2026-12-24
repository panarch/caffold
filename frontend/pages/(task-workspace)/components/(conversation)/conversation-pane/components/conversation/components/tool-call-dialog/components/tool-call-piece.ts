import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  type ActionHintPull,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { type TaskToolResultPart, taskImageUrl } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import {
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  ScrollSurfaces,
} from "#app/scroll-scope.js";
import { fileNameFromPath } from "#components/dom.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import "../../code-block.js";
import type { CaffoldCodeBlock } from "../../code-block.js";
import "../../message-attachments.js";
import type { CaffoldMessageAttachments } from "../../message-attachments.js";
import { copy } from "./tool-call-piece.locale.js";

import styles from "./tool-call-piece.css.js";

// What one box shows: a piece of what a tool call was given or returned, the
// image file it looked at, or a note where there is nothing.
export type ToolCallPiece =
  | TaskToolResultPart
  | { type: "image"; path: string }
  | { type: "none"; note: string };

/**
 * One box of a tool call's details. Text and JSON are a code block, and an
 * image file is a picture to preview; content that is not shown, or not
 * there, is a note.
 */
@customElement("caffold-tool-call-piece")
export class CaffoldToolCallPiece extends CaffoldElement {
  @property({ attribute: false })
  accessor piece: ToolCallPiece = { type: "none", note: "" };
  // Whether the call has ended, so all of the piece has come.
  @property({ attribute: false })
  accessor complete = false;

  static override styles = styles;

  private readonly surfaces = new ScrollSurfaces(this);
  private readonly block = new DrawnRef<CaffoldCodeBlock>(this);
  private readonly image = new DrawnRef<CaffoldMessageAttachments>(this);

  override render() {
    const piece = this.piece;

    switch (piece.type) {
      case "json":
        return this.codeBlock("JSON", asJson(piece.value));

      case "text":
        return this.codeBlock(message(copy.plainText), piece.text);

      case "binary":
        if (piece.mediaType) {
          return this.note(
            message(copy.mediaTypeNotShown, { mediaType: piece.mediaType }),
          );
        } else {
          return this.note(message(copy.binaryContentNotShown));
        }

      case "image":
        return html`<caffold-message-attachments
          ${drawn(this.image)}
          .attachments=${[
            {
              src: taskImageUrl(piece.path),
              name: fileNameFromPath(piece.path),
            },
          ]}
        ></caffold-message-attachments>`;

      case "none":
        return this.note(piece.note);
    }
  }

  // A note that turns into a code block brings controls with it, so the box
  // itself is watched along with what it draws.
  actionHintScope(pull: ActionHintPull = {}) {
    return mergeActionHintScopes(
      { mutationRoots: [this, this.renderRoot] },
      this.block.value?.actionHintScope(pull),
      this.image.value?.actionHintScope(pull),
    );
  }

  scrollSurfaceScope(pull: ScrollSurfacePull = {}) {
    return mergeScrollSurfaceScopes(
      this.surfaces.scope(pull),
      this.block.value?.scrollSurfaceScope(pull),
    );
  }

  private codeBlock(label: string, text: string) {
    return html`<caffold-code-block
      ${drawn(this.block)}
      .label=${label}
      .text=${text}
      .complete=${this.complete}
    ></caffold-code-block>`;
  }

  private note(text: string) {
    return html`<pre
      ${this.surfaces.surface({ id: "note", axes: ["horizontal"] })}
    >${text}</pre>`;
  }
}

function asJson(value: unknown) {
  return JSON.stringify(value, null, 2) ?? `${value}`;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-tool-call-piece": CaffoldToolCallPiece;
  }
}
