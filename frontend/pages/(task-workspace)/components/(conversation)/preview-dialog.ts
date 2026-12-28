import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { deletePreview, listPreviews, type Preview } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { directionalValue, message, messageParts } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import "#components/copy-value.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";
import "./content-dialog.js";
import type { CaffoldContentDialog } from "./content-dialog.js";
import { copy } from "./preview-dialog.locale.js";

import iconStyle from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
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

// Selection belongs to this list. The two native dialogs own open/close and focus.
type Removal = { row: Preview; phase: "confirm" | "deleting" };
type PreviewError = "readError" | "deleteError" | "cleanupError";

@customElement("caffold-preview-dialog")
export class CaffoldPreviewDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".button"),
    scopedStyle(iconStyle, ".icon"),
    styles,
  ];
  @property({ attribute: false }) accessor path = "";
  @state() private accessor rows: Preview[] | null = null;
  @state() private accessor removal: Removal | null = null;
  @state() private accessor error: PreviewError | null = null;

  private count = 0;
  private read?: AbortController;
  private readonly dialog = new DrawnRef<CaffoldContentDialog>(this);
  private readonly confirm = new DrawnRef<CaffoldFormDialog>(this);
  private readonly copies = new DrawnRefs<CaffoldCopyValue>(this);
  private readonly buttons = new DrawnRefs<HTMLButtonElement>(this);
  private readonly port = new DrawnRef<HTMLElement>(this);
  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this.port.value],
  });
  private readonly confirmHints = new ActionHints(this);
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

  protected override updated() {
    this.copies.prune();
    this.buttons.prune();
  }

  override disconnectedCallback() {
    this.deactivate();
    super.disconnectedCallback();
  }

  deactivate() {
    this.read?.abort();
    this.confirm.value?.close(undefined, { focusOpener: false });
    this.dialog.value?.close(undefined, { focusOpener: false });
    this.transition("leave");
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
        actionHints: (pull) =>
          mergeActionHintScopes(
            this.hints.scope(pull),
            ...(this.rows ?? []).map((row) =>
              this.copies.get(row.previewId)?.actionHintScope({
                ...pull,
                scopeId: `${pull.scopeId}:${row.previewId}`,
              }),
            ),
          ),
        scroll: (pull) =>
          this.surfaces.scope({ ...pull, label: message(copy.title) }),
      }) ?? [];
    const confirm =
      this.confirm.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.confirmHints.scope(pull),
      }) ?? [];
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
            ${this.error ? html`<p role="alert">${message(copy[this.error])}</p>` : nothing}
            ${this.contents()}
          </div>
        </div>
      </caffold-content-dialog>
      ${this.confirmation()}
    `;
  }

  private contents() {
    if (this.rows === null)
      return this.error
        ? nothing
        : html`<p role="status">${message(copy.loading)}</p>`;
    if (this.rows.length)
      return repeat(
        this.rows,
        (row) => row.previewId,
        (row) => this.item(row),
      );
    return html`
      <div class="empty">
        <strong>${message(copy.empty)}</strong>
        <p>${message(copy.request)}</p>
        <p>${message(copy.example)}</p>
      </div>
    `;
  }

  private dismiss() {
    this.read?.abort();
    this.rows = null;
    this.error = null;
  }

  private item(row: Preview) {
    const id = row.previewId;
    const remove = message(copy.removeTitle, {
      title: directionalValue(row.title),
    });

    return html`
      <article>
        <div class="text">
          ${this.heading(row)}
          ${row.description ? html`<p dir="auto">${row.description}</p>` : nothing}
          ${row.url ? nothing : html`<p>${message(copy.unavailable)}</p>`}
        </div>
        <button
          type="button"
          class="button"
          aria-label=${remove}
          title=${remove}
          ${drawn(this.buttons.of(id))}
          ${this.hints.button({
            id: `delete:${id}`,
            label: remove,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          @click=${() => this.ask(row)}
        >
          ${inlineIcon("Trash2", "", "icon")}${message(copy.remove)}
        </button>
      </article>
    `;
  }

  private heading(row: Preview) {
    if (!row.url) return html`<strong><bdi>${row.title}</bdi></strong>`;

    return html`
      <div class="heading">
        <a
          href=${row.url}
          target="_blank"
          rel="noreferrer"
          @click=${this.openPreview}
          ${this.hints.link({
            id: `open:${row.previewId}`,
            label: row.title,
            action: ACTION_HINT_ACTION.LINK_OPEN,
          })}
        >
          <bdi>${row.title}</bdi>${inlineIcon("ExternalLink", "", "external")}
        </a>
        <caffold-copy-value
          ${drawn(this.copies.of(row.previewId))}
          .value=${row.url}
          .label=${message(copy.link, { title: directionalValue(row.title) })}
        ></caffold-copy-value>
      </div>
    `;
  }

  private openPreview(event: MouseEvent) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }

    const link = event.currentTarget as HTMLAnchorElement;
    event.preventDefault();
    window.open(link.href, "_blank", "popup,noreferrer");
  }

  // Idle → confirm → deleting → idle. Cancel leaves confirmation, and
  // switching conversations drops any selection, including an in-flight one.
  private transition(
    ...input: ["ask", Preview] | ["submit" | "cancel" | "settled" | "leave"]
  ) {
    const [event, row] = input;
    const current = this.removal;
    switch (event) {
      case "ask":
        if (current || !this.rows?.includes(row)) return;
        this.removal = { row, phase: "confirm" };
        break;
      case "submit":
        if (current?.phase !== "confirm") return;
        this.removal = { row: current.row, phase: "deleting" };
        break;
      case "cancel":
        if (current?.phase !== "confirm") return;
        this.removal = null;
        break;
      case "settled":
        if (current?.phase !== "deleting") return;
        this.removal = null;
        break;
      case "leave":
        this.removal = null;
    }
    return this.removal;
  }

  private async ask(row: Preview) {
    const selected = this.transition("ask", row);
    if (!selected) return;
    await this.updateComplete;
    if (this.removal === selected)
      this.confirm.value?.show({ opener: this.buttons.get(row.previewId) });
  }

  private confirmation() {
    if (!this.removal) return nothing;
    const { phase, row } = this.removal;
    const busy = phase === "deleting";
    const cancel = message(copy.cancel);
    const remove = message(copy.remove);
    return html`
      <caffold-form-dialog
        danger
        ${drawn(this.confirm)}
        .keyboardId=${"remove-preview"}
        .busy=${busy}
        .heading=${message(copy.removeTitle, { title: directionalValue(row.title) })}
        @cancel=${(e: Event) => {
          if (busy) e.preventDefault();
        }}
        @close=${() => this.transition("cancel")}
      >
        <p slot="description">${message(copy.warning)}</p>
        <button
          slot="actions" class="button" value="cancel" autofocus
          ?disabled=${busy}
          ${this.confirmHints.button({
            id: "cancel",
            label: cancel,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
        >${inlineIcon("X", "", "icon")}${cancel}</button>
        <button
          slot="actions" class="button" data-emphasis="danger"
          ?disabled=${busy}
          ${this.confirmHints.button({
            id: "delete",
            label: remove,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          @click=${this.removeSelected}
        >${inlineIcon("Trash2", "", "icon")}${remove}</button>
      </caffold-form-dialog>
    `;
  }

  private async removeSelected() {
    const deletion = this.transition("submit");
    if (!deletion) return;
    const id = deletion.row.previewId;
    this.error = null;
    let warning: PreviewError | null = null;

    try {
      const result = await deletePreview(this.path, id);
      if (!result.filesRemoved) warning = "cleanupError";
    } catch {
      warning = "deleteError";
    }
    if (this.removal !== deletion) return;

    this.confirm.value?.close(undefined, { focusOpener: false });
    this.transition("settled");

    // The count change refreshes the list, before or after this response.
    this.error ??= warning;
    const retry = warning === "deleteError" && this.buttons.get(id);
    if (retry) retry.focus();
    else this.port.value?.focus();
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-preview-dialog": CaffoldPreviewDialog;
  }
}
