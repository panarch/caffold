import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { listPreviews, type Preview } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { directionalValue, message, messageParts } from "#app/localization.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import {
  type CaffoldPreviewList,
  type PreviewRemoval,
  previewListMessage,
} from "../preview-list.js";
import "./content-dialog.js";
import type { CaffoldContentDialog } from "./content-dialog.js";
import { copy } from "./preview-dialog.locale.js";

import styles from "./preview-dialog.css.js";

export function previewLabel(count: number) {
  const value = `(${count})`;
  return {
    text: message(copy.preview, { count: directionalValue(value, "ltr") }),
    content: messageParts(copy.preview, {
      count: html`<bdi class="preview-count" dir="ltr">${value}</bdi>`,
    }),
  };
}

@customElement("caffold-preview-dialog")
export class CaffoldPreviewDialog extends CaffoldElement {
  static override styles = styles;

  @property({ attribute: false }) accessor path = "";
  @state() private accessor rows: Preview[] | null = null;
  @state() private accessor error: "readError" | PreviewRemoval["warning"] =
    null;

  private count = 0;
  private read?: AbortController;
  private readonly dialog = new DrawnRef<CaffoldContentDialog>(this);
  private readonly list = new DrawnRef<CaffoldPreviewList>(this);
  private readonly port = new DrawnRef<HTMLElement>(this);
  private readonly surfaces = new ScrollSurfaces(this);

  get previewCount() {
    return this.count;
  }

  @property({ attribute: false })
  set previewCount(count: number) {
    if (count === this.count) return;
    this.count = count;
    if (this.dialog.value?.open) void this.refresh();
  }

  override disconnectedCallback() {
    this.deactivate();
    super.disconnectedCallback();
  }

  deactivate() {
    this.read?.abort();
    this.list.value?.deactivate();
    this.dialog.value?.close(undefined, { focusOpener: false });
    this.rows = null;
    this.error = null;
  }

  open(opener?: HTMLElement) {
    this.dialog.value?.show({ opener });
    void this.refresh();
  }

  private async refresh() {
    this.read?.abort();
    const read = new AbortController();
    this.read = read;
    if (this.error === "readError") this.error = null;
    try {
      const rows = await listPreviews(this.path, read.signal);
      if (read.signal.aborted) return;
      this.rows = rows;
    } catch {
      if (read.signal.aborted) return;
      this.rows = null;
      this.error = "readError";
    }
  }

  keyboardNavigationContexts() {
    const list =
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: ({ clipRoots = [], ...pull }) =>
          this.list.value?.actionHintScope({
            ...pull,
            clipRoots: this.port.value
              ? [this.port.value, ...clipRoots]
              : clipRoots,
          }),
        scroll: (pull) =>
          this.surfaces.scope({ ...pull, label: message(copy.title) }),
      }) ?? [];
    const confirm = this.list.value?.keyboardNavigationContexts() ?? [];
    if (!confirm.length) return list;
    for (const context of confirm)
      context.coveredModals = list.map((item) => item.root);
    return confirm;
  }

  override render() {
    return html`
      <caffold-content-dialog
        ${drawn(this.dialog)}
        narrow
        height="fit-content"
        .keyboardId=${"previews"}
        .heading=${message(copy.title)}
        .closeLabel=${message(copy.close)}
        @close=${this.dismiss}
      >
        <div
          class="list"
          tabindex="-1"
          ${drawn(this.port)}
          ${this.surfaces.surface({ id: "previews", clipRoots: () => [this.port.value] })}
        >
          <div class="contents">
            ${this.error ? html`<p role="alert">${previewListMessage(this.error)}</p>` : nothing}
            ${this.contents()}
            <caffold-preview-list
              ${drawn(this.list)}
              .path=${this.path}
              .rows=${this.rows ?? []}
              @caffold:preview-removal=${this.removed}
            ></caffold-preview-list>
          </div>
        </div>
      </caffold-content-dialog>
    `;
  }

  private contents() {
    if (this.rows === null)
      return this.error
        ? nothing
        : html`<p role="status">${previewListMessage("loading")}</p>`;
    if (this.rows.length) return nothing;
    return html`
      <div class="empty">
        <strong>${previewListMessage("empty")}</strong>
        <p>${message(copy.request)}</p>
        <p>${message(copy.example)}</p>
      </div>
    `;
  }

  private removed({ detail }: CustomEvent<PreviewRemoval>) {
    // The detail count drives the read, even if it precedes this response.
    if (this.error !== "readError") this.error = detail.warning;
    if (detail.warning !== "deleteError") this.port.value?.focus();
  }

  private dismiss() {
    this.read?.abort();
    this.rows = null;
    this.error = null;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-preview-dialog": CaffoldPreviewDialog;
  }
}
