import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import {
  emptyScrollSurfaceScope,
  type ScrollSurfacePull,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type { ThinkingEntry } from "../entries.js";
import { copy } from "./thinking.locale.js";
import "./markdown.js";
import type { CaffoldTaskMarkdown } from "./markdown.js";

import styles from "./thinking.css.js";

export interface ThinkingDisclosureIntentDetail {
  open: boolean;
}

// A reasoning entry opens while it is active unless the reader has chosen
// otherwise. Conversation remembers that choice when this row is drawn anew.
@customElement("caffold-task-thinking")
export class CaffoldTaskThinking extends CaffoldElement {
  @property({ attribute: false })
  accessor entry: ThinkingEntry | null = null;
  @property({ attribute: false })
  accessor chosenOpen: boolean | undefined;

  static override styles = styles;

  private readonly hints = new ActionHints(this);
  private readonly disclosure = new DrawnRef<HTMLDetailsElement>(this);
  private readonly summary = new DrawnRef<HTMLElement>(this);
  private readonly chevron = new DrawnRef<HTMLElement>(this);
  private readonly markdown = new DrawnRef<CaffoldTaskMarkdown>(this);

  override render() {
    const { entry } = this;
    if (!entry) return nothing;
    const restoredOpen = this.chosenOpen ?? entry.state === "active";
    const open = this.disclosure.value?.open ?? restoredOpen;
    return html`
      <details
        ${drawn(this.disclosure)}
        ?open=${restoredOpen}
        data-thinking-state=${entry.state}
        @toggle=${this.followDisclosure}
      >
        <summary
          ${drawn(this.summary)}
          ${this.hints.disclosure({
            id: "disclosure",
            label: message(open ? copy.collapseThinking : copy.expandThinking),
            action: ACTION_HINT_ACTION.DISCLOSURE_TOGGLE,
            anchor: () => this.chevron.value,
            when: Boolean(entry.disclosureKey),
          })}
          @click=${this.toggleDisclosure}
        >
          <span class="task-thinking-label">
            ${message(copy.thinking)}
            <span
              ${drawn(this.chevron)}
              class="task-thinking-disclosure-chevron"
              aria-hidden="true"
            ></span>
          </span>
          ${entry.time ? html`<time>${entry.time}</time>` : nothing}
        </summary>
        <div class="task-thinking-content">
          <caffold-task-markdown
            ${drawn(this.markdown)}
            thread-id=${entry.threadId || nothing}
            .fileLinks=${entry.fileLinks}
            .markdown=${entry.text}
          ></caffold-task-markdown>
        </div>
      </details>
    `;
  }

  disclosureOpen() {
    return Boolean(this.disclosure.value?.open);
  }

  disclosureAnchorTop() {
    return this.summary.value?.getBoundingClientRect().top ?? null;
  }

  actionHintScope({ clipRoots = [], ...pull }: ActionHintPull = {}) {
    const scope = { ...pull, clipRoots: [this, ...clipRoots] };
    return mergeActionHintScopes(
      this.hints.scope(scope),
      this.disclosureOpen()
        ? this.markdown.value?.actionHintScope(scope)
        : undefined,
    );
  }

  scrollSurfaceScope({ clipRoots = [], ...pull }: ScrollSurfacePull = {}) {
    if (this.disclosureOpen() && this.markdown.value) {
      return this.markdown.value.scrollSurfaceScope({
        ...pull,
        clipRoots: [this, ...clipRoots],
      });
    }
    return emptyScrollSurfaceScope();
  }

  // The click precedes the native toggle, so the transcript can measure the
  // summary while it is still where the reader activated it.
  private toggleDisclosure() {
    if (!this.entry?.disclosureKey) return;
    this.dispatchEvent(
      new CustomEvent<ThinkingDisclosureIntentDetail>(
        "caffold:task-thinking-disclosure-intent",
        {
          bubbles: true,
          composed: true,
          detail: { open: !this.disclosureOpen() },
        },
      ),
    );
  }

  // The browser has applied the toggle. Its current state names the Hint
  // even before Conversation sends another entry snapshot.
  private followDisclosure() {
    this.requestUpdate();
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-thinking": CaffoldTaskThinking;
  }

  interface HTMLElementEventMap {
    "caffold:task-thinking-disclosure-intent": CustomEvent<ThinkingDisclosureIntentDetail>;
  }
}
