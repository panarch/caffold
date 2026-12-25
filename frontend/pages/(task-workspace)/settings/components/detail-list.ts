import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import "#components/loading-text.js";

import styles from "./detail-list.css.js";

export interface SettingsDetailRow {
  key: string;
  label?: string;
  // Left out while it is still loading.
  value?: string | number | null;
  // A "loading" value is the phrase to show while the real one is read.
  kind?: "code" | "time" | "link" | "loading";
  datetime?: string;
  // Where a link goes, in a new tab, and what its Action Hint calls it.
  href?: string;
  linkLabel?: string;
  state?: string;
}

const UNKNOWN_VALUE = "—";

/**
 * A settings label/value list. Rows arrive as one snapshot and are matched by
 * key, so a list that already holds the right rows rewrites only what changed.
 * A row whose value is not known yet keeps its place and shows a placeholder.
 */
@customElement("caffold-settings-detail-list")
export class CaffoldSettingsDetailList extends CaffoldElement {
  @property({ attribute: false })
  accessor rows: readonly SettingsDetailRow[] = [];
  /** Whether the list closes a card: a line above it and none below. */
  @property({ type: Boolean, reflect: true })
  accessor boxed = false;

  static override styles = styles;

  private readonly hints = new ActionHints(this);

  override render() {
    const busy = this.rows.some(
      (row) => !known(row.value) || row.kind === "loading",
    );
    return html`<dl aria-busy=${busy ? "true" : nothing}>${repeat(
      this.rows,
      (row) => row.key,
      (row) =>
        html`<div data-key=${row.key}><dt>${row.label ?? ""}</dt><dd
          ?data-unknown=${!known(row.value)}
          data-state=${row.state || nothing}
        >${this.rowValue(row)}</dd></div>`,
    )}</dl>`;
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  // The value element carries the kind, so a kind change replaces it while a
  // plain value change writes text into the element already standing there.
  private rowValue(row: SettingsDetailRow) {
    if (!known(row.value)) {
      return UNKNOWN_VALUE;
    }

    const value = String(row.value);
    switch (row.kind) {
      case "code":
        return html`<code>${value}</code>`;
      case "time":
        return html`<time datetime=${row.datetime || nothing}>${value}</time>`;
      case "link":
        return html`<a
          ${this.hints.link({
            id: row.key,
            label: row.linkLabel,
            action: ACTION_HINT_ACTION.LINK_OPEN,
          })}
          href=${row.href || nothing}
          target="_blank"
          rel="noreferrer"
        >${value}</a>`;
      case "loading":
        return html`<caffold-loading-text>${value}</caffold-loading-text>`;
      default:
        return value;
    }
  }
}

function known(value: SettingsDetailRow["value"]) {
  return value !== undefined && value !== null;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-detail-list": CaffoldSettingsDetailList;
  }
}
