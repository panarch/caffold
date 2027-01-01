import { html, nothing, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { BotScheduleList, ScheduleRun } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { forDisplayLocale, isolateText, message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import {
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
} from "#app/scroll-scope.js";
import { DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import type { ScheduleItem } from "../../schedule-days.js";
import "./run-outcome.js";
import "./schedule-details.js";
import type {
  CaffoldScheduleDetails,
  ScheduleVersionDetail,
} from "./schedule-details.js";
import { OpenItem } from "./schedule-items/open-item.js";
import { copy } from "./schedule-items.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import loadingRing from "#app/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/loading-ring.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./schedule-items.css.js";

export interface ScheduleOpenDetail extends ScheduleVersionDetail {
  botId: string;
}

const clock = forDisplayLocale(
  (locale) =>
    new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }),
);
const dayAndClock = forDisplayLocale(
  (locale) =>
    new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }),
);

/**
 * The items of one day, each a row that opens in place. A row for several runs
 * opens on the runs themselves. The owner scrolls the list and decides where
 * another version of a schedule opens.
 */
@customElement("caffold-schedule-items")
export class CaffoldScheduleItems extends CaffoldElement {
  static override styles = [
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(buttonStyle, ".more"),
    scopedStyle(loadingRing, ".spinner"),
    scopedStyle(busySpin, ".spinner"),
    styles,
  ];

  @property({ attribute: false }) accessor items: ScheduleItem[] = [];
  // Names each item's Bot, where several Bots are shown together.
  @property({ attribute: false })
  accessor botNames: ReadonlyMap<string, string> | null = null;
  // Every item is a run, so no row needs to say so.
  @property({ attribute: false }) accessor onlyRuns = false;

  private readonly opened = new Map<string, OpenItem>();
  private readonly hints = new ActionHints(this);
  private readonly rows = new DrawnRefs<HTMLButtonElement>(this);
  private readonly details = new DrawnRefs<CaffoldScheduleDetails>(this);

  override disconnectedCallback() {
    for (const open of this.opened.values()) open.read.close();
    this.opened.clear();
    super.disconnectedCallback();
  }

  actionHintScope(pull: ActionHintPull) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      ...this.shownDetails().map(([key, details]) =>
        details.actionHintScope({ ...pull, scopeId: `${pull.scopeId}:${key}` }),
      ),
    );
  }

  scrollSurfaceScope(pull: ScrollSurfacePull) {
    return mergeScrollSurfaceScopes(
      ...this.shownDetails().map(([key, details]) =>
        details.scrollSurfaceScope({
          ...pull,
          scopeId: `${pull.scopeId}:${key}`,
        }),
      ),
    );
  }

  // The live list of schedules can move an open one on, or end it.
  refresh(botId: string, schedules: BotScheduleList["schedules"]) {
    for (const { read } of this.opened.values()) read.refresh(botId, schedules);
  }

  protected override willUpdate(changes: PropertyValues<this>) {
    if (!changes.has("items")) return;

    for (const [key, open] of [...this.opened]) {
      const item = this.current(open.item);
      if (item && (item.key === key || !this.opened.has(item.key))) {
        this.opened.delete(key);
        this.opened.set(item.key, open);
        open.follow(item);
      } else {
        this.opened.delete(key);
        open.read.close();
      }
    }
  }

  // What has the focus can leave with a change. Its row keeps it then.
  protected override update(changes: PropertyValues<this>) {
    const focus = this.shadowRoot?.activeElement;
    const held =
      focus &&
      (changes.get("items") ?? this.items).find(({ key }) =>
        this.rows.get(key)?.parentElement?.contains(focus),
      );
    super.update(changes);

    const item = held && !focus.isConnected && this.current(held);
    if (item) this.rows.get(item.key)?.focus({ preventScroll: true });
  }

  protected override updated() {
    this.rows.prune();
    this.details.prune();
  }

  override render() {
    return repeat(
      this.items,
      ({ key }) => key,
      (item) => this.entry(item),
    );
  }

  private entry(item: ScheduleItem) {
    const { key, name, count } = item;
    const open = this.opened.get(key);
    const read = open?.read;
    const expanded = Boolean(read?.detail);
    const botName = this.botNames?.get(item.botId);

    return html`<div class="entry">
      <button
        ${drawn(this.rows.of(key))}
        ${this.hints.button({
          id: `item:${key}`,
          label: name,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        })}
        type="button"
        class="row"
        aria-expanded=${String(expanded)}
        aria-busy=${String(Boolean(read?.pending))}
        @click=${() => this.toggle(item)}
      >
        <span class="time">
          ${this.time(item.first)}${count > 1 ? html`–<br />${this.time(item.last)}` : nothing}
        </span>
        <span class="subject">
          <span
            ><bdi class="name">${name}</bdi
            >${count > 1 ? html` <span class="count">${isolateText(`×${count}`, "ltr")}</span>` : nothing}</span
          >
          ${botName ? html`<bdi class="bot">${botName}</bdi>` : nothing}
        </span>
        ${this.standing(item)}
        <span class="indicator" aria-hidden="true">
          ${
            read?.spinningId && !open?.extending
              ? html`<span class="spinner"></span>`
              : inlineIcon(expanded ? "ChevronUp" : "ChevronDown", "", "icon")
          }
        </span>
      </button>
      ${open && (read?.failed || expanded) ? this.opening(item, open) : nothing}
    </div>`;
  }

  private time(at: Date) {
    return html`<time datetime=${at.toISOString()}>${clock().format(at)}</time>`;
  }

  private standing({ run, count, rejected, unconfirmed }: ScheduleItem) {
    if (!run)
      return html`<span class="standing reservation">${inlineIcon("Clock3", "", "icon")}${message(copy.ahead)}</span>`;

    if (!rejected && !unconfirmed)
      return this.onlyRuns
        ? nothing
        : html`<span class="standing">${inlineIcon("History", "", "icon")}${message(copy.run)}</span>`;

    const outcome = (result: ScheduleRun["result"], ended: number) =>
      ended
        ? html`<caffold-run-outcome
            .result=${result}
            .count=${count > 1 ? ended : undefined}
          ></caffold-run-outcome>`
        : nothing;
    return html`<span class="outcomes">
      ${outcome("rejected", rejected)}${outcome("unconfirmed", unconfirmed)}
    </span>`;
  }

  private opening(item: ScheduleItem, open: OpenItem) {
    const { read, runs, more, extending } = open;
    const alone = runs.length === 1 && !more ? runs[0] : null;

    return html`
      <caffold-schedule-details
        ${drawn(this.details.of(item.key))}
        .inRow=${true}
        .schedule=${read.detail}
        .run=${alone}
        .failed=${read.failed !== null && !extending}
        @caffold:schedule-retry=${() => this.retry(item.key, open)}
        @caffold:schedule-version=${(
          event: CustomEvent<ScheduleVersionDetail>,
        ) => this.openVersion(item.botId, event.detail)}
      >${runs.length && !alone ? this.runList(item, open) : nothing}</caffold-schedule-details>
    `;
  }

  private runList(item: ScheduleItem, open: OpenItem) {
    return html`<div class="runs">
      <ul>
        ${repeat(
          open.runs,
          ({ runId }) => runId,
          (run) => this.run(item, run),
        )}
      </ul>
      ${open.more ? this.rest(item, open) : nothing}
    </div>`;
  }

  // The time it was planned for stands beside only when it is another one.
  private run({ day }: ScheduleItem, run: ScheduleRun) {
    const at = new Date(run.attemptedAt);
    const plannedAt = new Date(run.scheduledAt);
    const sameDay = plannedAt >= day[0] && plannedAt < day[1];
    const planned = (sameDay ? clock() : dayAndClock()).format(plannedAt);

    return html`<li>
      ${this.time(at)}
      <caffold-run-outcome .result=${run.result}></caffold-run-outcome>
      ${
        planned === clock().format(at)
          ? nothing
          : html`<span class="planned">${message(copy.planned, { time: planned })}</span>`
      }
      ${run.reason ? html`<p dir="auto">${run.reason}</p>` : nothing}
    </li>`;
  }

  private rest(item: ScheduleItem, open: OpenItem) {
    const failed = open.extending && open.read.failed !== null;
    const label = message(failed ? copy.retry : copy.more);

    return html`<div class="rest">
      ${failed ? html`<span role="alert">${message(copy.failed)}</span>` : nothing}
      <button
        type="button"
        class="more"
        ${this.hints.button({
          id: `more:${item.key}`,
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        })}
        aria-busy=${String(open.extending && open.read.pending)}
        @click=${() => (failed ? open.open() : open.extend())}
      >
        ${
          open.extending && open.read.spinningId
            ? html`<span class="spinner" aria-hidden="true"></span>`
            : inlineIcon(failed ? "RefreshCw" : "ChevronDown", "", "icon")
        }
        ${label}
      </button>
    </div>`;
  }

  private toggle(item: ScheduleItem) {
    const open = this.opened.get(item.key);
    if (open?.read.detail || open?.read.pending) {
      this.opened.delete(item.key);
      open.read.close();
      return;
    }

    const opening = open ?? new OpenItem(item, () => this.requestUpdate());
    this.opened.set(item.key, opening);
    opening.open();
  }

  private retry(key: string, open: OpenItem) {
    this.rows.get(key)?.focus({ preventScroll: true });
    open.open();
  }

  private openVersion(botId: string, version: ScheduleVersionDetail) {
    this.dispatchEvent(
      new CustomEvent<ScheduleOpenDetail>("caffold:schedule-open", {
        bubbles: true,
        composed: true,
        detail: { ...version, botId },
      }),
    );
  }

  // The same item, or the runs that the last of its reservations joined.
  private current({ key, scheduleId }: ScheduleItem) {
    return (
      this.items.find((item) => item.key === key) ??
      this.items.find((item) => item.run && item.scheduleId === scheduleId)
    );
  }

  private shownDetails() {
    return [...this.opened.keys()].flatMap((key) => {
      const details = this.details.get(key);
      return details ? [[key, details] as const] : [];
    });
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:schedule-open": CustomEvent<ScheduleOpenDetail>;
  }

  interface HTMLElementTagNameMap {
    "caffold-schedule-items": CaffoldScheduleItems;
  }
}
