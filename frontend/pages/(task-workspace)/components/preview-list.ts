import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { deletePreview, type Preview } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { directionalValue, message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import "#components/copy-value.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./preview-list.locale.js";

import iconStyle from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./preview-list.css.js";

export interface PreviewRemoval {
  previewId: string;
  warning: "deleteError" | "cleanupError" | null;
}

export function previewListMessage(
  key:
    | "empty"
    | "loading"
    | "readError"
    | NonNullable<PreviewRemoval["warning"]>,
) {
  return message(copy[key]);
}

// The parent owns the snapshot. One list owns its controls and confirmation.
type Removal = { row: Preview; phase: "confirm" | "deleting" };

@customElement("caffold-preview-list")
export class CaffoldPreviewList extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".button"),
    scopedStyle(iconStyle, ".icon"),
    styles,
  ];
  @property({ attribute: false }) accessor path = "";
  @property({ attribute: false }) accessor rows: readonly Preview[] = [];
  @state() private accessor removal: Removal | null = null;

  private readonly confirm = new DrawnRef<CaffoldFormDialog>(this);
  private readonly copies = new DrawnRefs<CaffoldCopyValue>(this);
  private readonly buttons = new DrawnRefs<HTMLButtonElement>(this);
  private readonly hints = new ActionHints(this);
  private readonly confirmHints = new ActionHints(this);

  protected override updated() {
    this.copies.prune();
    this.buttons.prune();
  }

  override disconnectedCallback() {
    this.deactivate();
    super.disconnectedCallback();
  }

  deactivate() {
    this.confirm.value?.close(undefined, { focusOpener: false });
    this.transition("leave");
  }

  actionHintScope(pull: ActionHintPull) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      ...this.rows.map((row) =>
        this.copies.get(row.previewId)?.actionHintScope({
          ...pull,
          scopeId: `${pull.scopeId}:${row.previewId}`,
        }),
      ),
    );
  }

  keyboardNavigationContexts() {
    return (
      this.confirm.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.confirmHints.scope(pull),
      }) ?? []
    );
  }

  override render() {
    return html`
      ${repeat(
        this.rows,
        (row) => row.previewId,
        (row) => this.item(row),
      )}
      ${this.confirmation()}
    `;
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
  // leaving the list drops any selection, including an in-flight one.
  private transition(
    ...input: ["ask", Preview] | ["submit" | "cancel" | "settled" | "leave"]
  ) {
    const [event, row] = input;
    const current = this.removal;
    switch (event) {
      case "ask":
        if (current || !this.rows.includes(row)) return;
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
        @cancel=${this.cancel}
      >
        <p slot="description">${message(copy.warning)}</p>
        <button
          slot="actions" class="button"
          ?disabled=${busy}
          @click=${this.cancel}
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

  private cancel(event: Event) {
    event.preventDefault();
    if (this.removal?.phase !== "confirm") return;

    // Closing restores focus before the native close event. The opener must
    // already accept another activation when it gets focus back.
    this.transition("cancel");
    this.confirm.value?.close();
  }

  private async removeSelected() {
    const deletion = this.transition("submit");
    if (!deletion) return;
    const id = deletion.row.previewId;
    let warning: PreviewRemoval["warning"] = null;

    try {
      const result = await deletePreview(this.path, id);
      if (!result.filesRemoved) warning = "cleanupError";
    } catch {
      warning = "deleteError";
    }
    if (this.removal !== deletion) return;

    this.confirm.value?.close(undefined, { focusOpener: false });
    this.transition("settled");

    this.dispatchEvent(
      new CustomEvent<PreviewRemoval>("caffold:preview-removal", {
        detail: { previewId: id, warning },
      }),
    );
    if (warning === "deleteError") this.buttons.get(id)?.focus();
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:preview-removal": CustomEvent<PreviewRemoval>;
  }

  interface HTMLElementTagNameMap {
    "caffold-preview-list": CaffoldPreviewList;
  }
}
