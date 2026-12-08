import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { fetchInChunks } from "#app/chunked-fetch.js";
import { message } from "#app/localization.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./image-preview-dialog.locale.js";
import "#components/loading-text.js";
import { CaffoldElement } from "#app/caffold-element.js";
import "./content-dialog.js";
import type { CaffoldTaskContentDialog } from "./content-dialog.js";

import styles from "./image-preview-dialog.css.js";

export const TASK_IMAGE_PREVIEW_EVENT = "caffold:task-image-preview";

// A picture to see larger: where it is, and the name it shows under.
export interface TaskImagePreviewRequest {
  src: string;
  name: string;
}

export function requestTaskImagePreview(
  target: Element,
  image: Partial<TaskImagePreviewRequest> = {},
) {
  const src = `${image.src ?? ""}`.trim();
  if (!src) {
    return false;
  }
  target.dispatchEvent(
    new CustomEvent<TaskImagePreviewRequest>(TASK_IMAGE_PREVIEW_EVENT, {
      bubbles: true,
      composed: true,
      detail: {
        src,
        name: `${image.name ?? ""}`.trim(),
      },
    }),
  );
  return true;
}

// What the preview shows: the picture, that it is still loading, or that it
// cannot be shown.
type PictureView = "image" | "loading" | "unavailable";

/** One picture from a Task, larger, in a dialog over the Tasks screen. */
@customElement("caffold-task-image-preview-dialog")
export class CaffoldTaskImagePreviewDialog extends CaffoldElement {
  @state()
  private accessor name = "";
  @state()
  private accessor src = "";
  @state()
  private accessor view: PictureView = "image";

  static override styles = styles;

  private picture: { fetching: AbortController; objectUrl: string } | null =
    null;
  private readonly content = new DrawnRef<CaffoldTaskContentDialog>(this);

  keyboardNavigationContexts() {
    return this.content.value?.keyboardNavigationContexts() ?? [];
  }

  openImage(image: Partial<TaskImagePreviewRequest> = {}) {
    const src = `${image.src ?? ""}`.trim();
    if (!src) {
      return false;
    }
    this.name = `${image.name ?? ""}`.trim() || message(copy.attachedImage);
    this.releasePicture();
    const inline = src.startsWith("data:");
    // Until the picture is drawn, the preview says it is loading rather than
    // showing an empty image the browser would draw as broken.
    this.src = inline ? src : "";
    this.view = inline ? "image" : "loading";
    if (!inline) {
      this.showFetchedPicture(src);
    }
    this.content.value?.show();
    return true;
  }

  dismiss() {
    this.content.value?.close(undefined, { focusOpener: false });
  }

  override render() {
    return html`<caffold-task-content-dialog
      ${drawn(this.content)}
      wide
      .heading=${message(copy.imagePreview)}
      .subheading=${this.name}
      .closeLabel=${message(copy.closeImagePreview)}
      .keyboardId=${"task-image-preview"}
      @close=${this.reset}
    >
      <div class="task-image-preview-body">
        <div class="task-image-preview-viewport">
          <img
            data-task-image-preview-image
            alt=${this.name}
            src=${this.src || nothing}
            ?hidden=${this.view !== "image"}
            @load=${this.showLoaded}
            @error=${this.showUnavailable}
          >
          <caffold-loading-text
            data-task-image-preview-loading
            ?hidden=${this.view !== "loading"}
          >${message(copy.loadingImage)}</caffold-loading-text>
          <p
            class="task-image-preview-unavailable"
            data-task-image-preview-unavailable
            ?hidden=${this.view !== "unavailable"}
          >${message(copy.imagePreviewUnavailable)}</p>
        </div>
      </div>
    </caffold-task-content-dialog>`;
  }

  // A picture the server holds is fetched in cells; the list that opened the
  // preview has usually fetched it already.
  private showFetchedPicture(src: string) {
    const fetching = new AbortController();
    const picture = { fetching, objectUrl: "" };
    this.picture = picture;
    fetchInChunks(src, { signal: fetching.signal }).then(
      ({ file }) => {
        if (this.picture !== picture) {
          return;
        }
        picture.objectUrl = URL.createObjectURL(file);
        this.src = picture.objectUrl;
      },
      (error) => {
        if (
          this.picture === picture &&
          (error as Error | null)?.name !== "AbortError"
        ) {
          this.showUnavailable();
        }
      },
    );
  }

  private releasePicture() {
    const picture = this.picture;
    if (!picture) {
      return;
    }
    this.picture = null;
    picture.fetching.abort();
    if (picture.objectUrl) {
      URL.revokeObjectURL(picture.objectUrl);
    }
  }

  private showLoaded() {
    this.view = "image";
  }

  private showUnavailable() {
    this.view = "unavailable";
  }

  private reset() {
    this.releasePicture();
    this.name = "";
    this.src = "";
    this.view = "image";
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-image-preview-dialog": CaffoldTaskImagePreviewDialog;
  }

  interface HTMLElementEventMap {
    [TASK_IMAGE_PREVIEW_EVENT]: CustomEvent<TaskImagePreviewRequest>;
  }
}
