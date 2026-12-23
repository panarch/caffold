import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { TaskEvent } from "#app/api.js";
import { message } from "#app/localization.js";
import { eventIdentityKey } from "#app/pages/(task-workspace)/task-events.js";
import {
  formatDate,
  taskEventObservedMs,
} from "#app/pages/(task-workspace)/task-format.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import { isCommandEvent, type RunKind, runGroupIdentity } from "../runs.js";
import { copy } from "./run-group.locale.js";
import "./command.js";
import "./tool-call.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { CaffoldCommand } from "./command.js";
import { runGroupPresentation } from "./run-group/model.js";
import type { CaffoldToolCall } from "./tool-call.js";

import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./run-group.css.js";

const CHEVRON = "task-run-group-chevron-icon";

// Whether each group was left open, by group identity. A group's entry is drawn
// anew when its turn finishes and folds into work details, and when the Task is
// opened again; the group should still be open or closed as the person left it.
const disclosureStateByIdentity = new Map<string, boolean>();

export interface RunGroupDisclosureIntentDetail {
  identity: string;
  open: boolean;
}

// Consecutive commands or tool calls, folded into one
// entry that opens to a row for each. Each row keeps its element while the
// group grows, so a row someone is looking at or has focused is not drawn
// again under them.
@customElement("caffold-run-group")
export class CaffoldRunGroup extends CaffoldElement {
  @property({ attribute: false })
  accessor identity = "";
  @property({ attribute: false })
  accessor runKind: RunKind = "command";
  @property({ attribute: false, hasChanged: changedEventList })
  accessor events: TaskEvent[] = [];

  static override styles = [
    scopedStyle(busySpin, ".task-run-group-spinner"),
    styles,
  ];

  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this],
  });
  private readonly details = new DrawnRef<HTMLDetailsElement>(this);
  private readonly summary = new DrawnRef<HTMLElement>(this);
  private readonly chevron = new DrawnRef<HTMLElement>(this);
  private readonly list = new DrawnRef<HTMLOListElement>(this);
  private readonly rows = new DrawnRefs<CaffoldCommand | CaffoldToolCall>(this);

  // Keep a visited body while this disclosure is mounted, including
  // its native scroll positions. A closed summary needs no child views.
  private openedIdentity?: string;

  // The summary toggles the native disclosure; drawing again keeps what the
  // person chose.
  override render() {
    const presentation = runGroupPresentation(this.runKind, this.events);
    const open = this.rememberedOpen();
    return html`
      <details
        ${drawn(this.details)}
        class="task-run-group-disclosure"
        ?data-running=${presentation.inProgress}
        ?open=${open}
        @toggle=${this.followDisclosure}
      >
        <summary
          ${drawn(this.summary)}
          ${this.hints.disclosure({
            id: `disclosure:${encodeURIComponent(this.identity)}`,
            label: `${open ? message(copy.collapse) : message(copy.expand)} ${presentation.label}`,
            action: ACTION_HINT_ACTION.DISCLOSURE_TOGGLE,
            anchor: () => this.chevron.value,
            when: Boolean(this.identity),
          })}
          class="task-run-group-summary"
          @click=${this.toggleDisclosure}
        >
          <span class="task-run-group-label">
            <span
              class="task-run-group-label-text"
            >${presentation.label}</span>
            <span
              ${drawn(this.chevron)}
              class="task-run-group-chevron"
              aria-hidden="true"
            >
              ${inlineIcon(
                "ChevronRight",
                message(copy.collapsed),
                `${CHEVRON} task-run-group-chevron-collapsed`,
              )}
              ${inlineIcon(
                "ChevronDown",
                message(copy.expanded),
                `${CHEVRON} task-run-group-chevron-expanded`,
              )}
            </span>
          </span>
          <span class="sr-only">${presentation.statusLabel}</span>
          <span
            class="task-run-group-results"
            aria-hidden="true"
            title=${presentation.statusLabel}
          >
            <span
              class="task-run-group-progress"
              ?hidden=${!presentation.inProgress}
            ><span class="task-run-group-spinner"></span></span>
            <span
              class="task-run-group-failed"
              ?hidden=${!presentation.failed}
            >${inlineIcon("TriangleAlert", "", "task-run-group-icon")}${presentation.failed}</span>
            <span
              class="task-run-group-declined"
              ?hidden=${!presentation.declined}
            >${inlineIcon("CircleSlash", "", "task-run-group-icon")}${presentation.declined}</span>
          </span>
        </summary>
        <ol ${drawn(this.list)} class="task-run-group-list">${repeat(
          open || this.openedIdentity === this.identity ? this.events : [],
          itemKey,
          (event) => {
            const key = itemKey(event);
            if (isCommandEvent(event)) {
              return html`<li
                class="task-run-group-item"
                data-item-key=${key}
              >
                <caffold-command
                  ${drawn(this.rows.of(key))}
                  data-command-grouped
                  .event=${event}
                ></caffold-command>
              </li>`;
            }
            if (event.type === "tool_call") {
              return html`<li
                class="task-run-group-item"
                data-item-key=${key}
              >
                <caffold-tool-call
                  ${drawn(this.rows.of(key))}
                  data-tool-call-grouped
                  .event=${event}
                ></caffold-tool-call>
              </li>`;
            }
            // An empty thinking block has nothing to show but when the agent
            // thought.
            const observedMs = taskEventObservedMs(event);
            return html`<li
              class="task-run-group-item task-run-group-thinking"
              data-item-key=${key}
            >
              <div class="task-run-group-thinking-row">
                <span>${message(copy.thinking)}</span>
                <time ?hidden=${observedMs === null}>${
                  observedMs === null ? "" : formatDate(observedMs)
                }</time>
              </div>
            </li>`;
          },
        )}</ol>
      </details>
    `;
  }

  override updated() {
    this.rows.prune();
    if (this.disclosureOpen()) this.openedIdentity = this.identity;
  }

  disclosureOpen() {
    return Boolean(this.disclosure?.open);
  }

  disclosureAnchorTop() {
    return this.summary.value?.getBoundingClientRect().top ?? null;
  }

  // A folded group's rows are not on screen.
  actionHintScope({
    scopeId = "",
    clipRoots = [],
    ...pull
  }: ActionHintPull = {}) {
    const own = this.hints.scope({ ...pull, scopeId, clipRoots });
    const list = this.list.value;
    const rowScopes =
      this.disclosure?.open && list
        ? this.events.map((event) => {
            const key = itemKey(event);
            return this.rows.get(key)?.actionHintScope({
              scopeId: `${scopeId}:${this.runKind}:${key}`,
              clipRoots: [this, list, ...clipRoots],
            });
          })
        : [];
    return mergeActionHintScopes(own, ...rowScopes);
  }

  private toggleDisclosure() {
    const disclosure = this.disclosure;
    if (!disclosure) {
      return;
    }
    const open = !disclosure.open;
    // Prepare the body for the native toggle without changing the open
    // attribute before the browser handles the click.
    if (open) {
      this.openedIdentity = this.identity;
      this.requestUpdate();
    }
    this.dispatchEvent(
      new CustomEvent<RunGroupDisclosureIntentDetail>(
        "caffold:run-group-disclosure-intent",
        {
          bubbles: true,
          composed: true,
          detail: { identity: this.identity, open },
        },
      ),
    );
  }

  // The disclosure has opened or closed, so its Action Hint says the other.
  private followDisclosure() {
    disclosureStateByIdentity.set(this.identity, this.disclosureOpen());
    this.requestUpdate();
  }

  // A group that took in another keeps that group's state when it has none of
  // its own: the earlier items of a long run can load after the run was
  // opened, which gives the run a new first item.
  private rememberedOpen() {
    const own = disclosureStateByIdentity.get(this.identity);
    if (own !== undefined) {
      return own;
    }
    return this.events
      .filter((event) => event.type !== "reasoning")
      .some(
        (event) =>
          disclosureStateByIdentity.get(
            runGroupIdentity(this.runKind, [event]),
          ) === true,
      );
  }

  private get disclosure() {
    return this.details.value;
  }
}

function itemKey(event: TaskEvent) {
  return eventIdentityKey(event) || event.id;
}

function changedEventList(next: TaskEvent[], previous?: TaskEvent[]) {
  return (
    !previous ||
    next.length !== previous.length ||
    next.some((event, index) => event !== previous[index])
  );
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-run-group": CaffoldRunGroup;
  }

  interface HTMLElementEventMap {
    "caffold:run-group-disclosure-intent": CustomEvent<RunGroupDisclosureIntentDetail>;
  }
}
