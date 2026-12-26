import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { ActiveBot, Workspace } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { countMessage, displayLocale, message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import "#components/form-dialog.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { inlineIcon } from "#components/icons.js";
import "#components/segmented-control.js";
import type { CaffoldSegmentedControl } from "#components/segmented-control.js";
import { taskThreadStatusType } from "../../runtime-state.js";

import iconStyle from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactStyle from "#app/component-styles/compact-icon-button.css.js";
import "../../components/(conversation)/conversation-status-chip.js";
import {
  type Call,
  callsByDay,
  configure,
  dateLabel,
  dayLabel,
  event,
  finishedCalls,
  historyPage,
  removeDay,
  resultLabel,
  settings,
} from "../../voice-chat/model.js";
import { copy } from "./page.locale.js";

import styles from "./page.css.js";

type Removal = {
  from: number;
  ids: string[];
  phase: "loading" | "ready" | "deleting" | "failed";
};

function count(calls: number) {
  return countMessage(calls, copy.callCount, copy.callCounts);
}

@customElement("caffold-call-list")
export class CaffoldCallList extends CaffoldElement {
  static override styles = [
    scopedStyle(compactStyle, ".tool"),
    scopedStyle(iconStyle, ".icon"),
    scopedStyle(buttonStyle, ".button"),
    styles,
  ];

  @property({ attribute: false }) accessor groups: Workspace[] = [];
  @state() private accessor tab: "recent" | "contacts" | null = null;
  @state() private accessor rows: Call[] = [];
  @state() private accessor load:
    | "ready"
    | "loading"
    | "failed"
    | "moreFailed" = "ready";
  @state() private accessor removal: Removal | null = null;
  private lastDayCount: number | null = null;
  private observer?: IntersectionObserver;
  private readonly end = new DrawnRef<HTMLDivElement>(this);
  private readonly records = new DrawnRefs<HTMLButtonElement>(this);
  private readonly confirm = new DrawnRef<CaffoldFormDialog>(this);
  private readonly confirmHints = new ActionHints(this);
  @state() private accessor cursor: string | null = null;

  private active = false;
  private version = 0;
  private readonly tabs = new DrawnRef<CaffoldSegmentedControl>(this);
  private readonly port = new DrawnRef<HTMLDivElement>(this);
  private readonly hints = new ActionHints(this, { clipRoots: () => [this] });
  private readonly surfaces = new ScrollSurfaces(this);

  activate(groups: Workspace[]) {
    this.groups = groups;
    if (this.active) return;
    this.active = true;
    this.tab = null;
    this.rows = [];
    this.cursor = null;
    this.lastDayCount = null;
    void this.refresh();
  }

  deactivate() {
    this.active = false;
    this.version++;
    this.observer?.disconnect();
    this.observer = undefined;
    this.confirm.value?.close(undefined, { focusOpener: false });
    this.removal = null;
  }

  override disconnectedCallback() {
    this.deactivate();
    super.disconnectedCallback();
  }

  async refresh(more = false) {
    if (!this.active || (more && (!this.cursor || this.load === "loading")))
      return;
    const version = ++this.version;
    this.load = "loading";
    try {
      // A history event can arrive several pages into the list. Keep the
      // loaded prefix visible until its replacement is ready.
      const rows = more ? [...this.rows] : [];
      let cursor = more ? this.cursor : null;
      do {
        const page = await historyPage(cursor ?? undefined);
        if (version !== this.version) return;
        rows.push(...page.calls);
        cursor = page.nextCursor;
      } while (!more && cursor && rows.length < this.rows.length);

      // The final day can straddle a page boundary.
      const last = rows.at(-1);
      const tail = cursor && last ? await finishedCalls(last.createdAt) : null;
      if (version !== this.version) return;
      if (!this.tab) {
        if (rows.length) this.tab = "recent";
        else {
          const config = await settings();
          if (version !== this.version) return;
          if (!config.providers.some((p) => p.configured)) configure(this);
          else this.tab = "contacts";
        }
      }
      const anchor = !more && this.readingPosition();
      this.rows = rows;
      this.cursor = cursor;
      this.lastDayCount = tail?.length ?? null;
      this.load = "ready";
      if (anchor) {
        await this.updateComplete;
        const port = this.port.value;
        const button = this.records.get(anchor.id);
        if (port && button && version === this.version)
          port.scrollTop += button.getBoundingClientRect().top - anchor.top;
      }
    } catch {
      if (version === this.version) this.load = more ? "moreFailed" : "failed";
    }
  }

  private readingPosition() {
    const port = this.port.value;
    if (!port?.scrollTop || this.tab !== "recent") return;
    const top = port.getBoundingClientRect().top;
    for (const row of this.rows) {
      const bounds = this.records.get(row.callId)?.getBoundingClientRect();
      if (bounds && bounds.bottom > top)
        return { id: row.callId, top: bounds.top };
    }
    return;
  }

  actionHintScope() {
    return mergeActionHintScopes(
      this.hints.scope({ scopeId: "calls", clipRoots: [this] }),
      this.tabs.value?.actionHintScope({
        scopeId: "calls:tabs",
        clipRoots: [this],
        actionId: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        continuesSession: true,
      }),
    );
  }

  scrollSurfaceScope() {
    return this.surfaces.scope({
      scopeId: "calls",
      clipRoots: [this],
      label: message(copy.title),
    });
  }

  keyboardNavigationContexts() {
    return (
      this.confirm.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.confirmHints.scope(pull),
      }) ?? []
    );
  }

  private hint(id: string, label: string) {
    return this.hints.button({
      id,
      label,
      action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
    });
  }

  protected override updated() {
    this.records.prune();
    const end = this.end.value;
    if (!this.active || this.load !== "ready" || !end || !this.port.value) {
      this.observer?.disconnect();
      this.observer = undefined;
    } else if (!this.observer) {
      this.observer = new IntersectionObserver(
        (entries, observer) => {
          if (
            observer === this.observer &&
            entries.some((e) => e.isIntersecting)
          )
            void this.refresh(true);
        },
        { root: this.port.value, rootMargin: "0px 0px 100px" },
      );
      this.observer.observe(end);
    }
    this.tabs.value?.setSnapshot({
      label: message(copy.title),
      selected: this.tab ?? "",
      choices: [
        { value: "recent", label: message(copy.recent), icon: "History" },
        { value: "contacts", label: message(copy.contacts), icon: "Bot" },
      ],
    });
  }

  private chooseTab(
    event: HTMLElementEventMap["caffold:segmented-control-intent"],
  ) {
    const tab = event.detail.value;
    if (tab === "recent" || tab === "contacts") this.tab = tab;
  }

  override render() {
    const settingsLabel = message(copy.settings);
    const description =
      this.tab === "recent" ? copy.recentDescription : copy.contactsDescription;
    return html`
      <header>
        <h2>${message(copy.title)}</h2>
        <caffold-segmented-control
          ${drawn(this.tabs)}
          @caffold:segmented-control-intent=${this.chooseTab}
        ></caffold-segmented-control>
        <button
          class="tool"
          ${this.hint("settings", settingsLabel)}
          title=${settingsLabel}
          aria-label=${settingsLabel}
          @click=${() => configure(this)}
        >
          ${inlineIcon("Settings", "", "icon")}
        </button>
      </header>
      <div
        class="scroll"
        ${drawn(this.port)}
        ${this.surfaces.surface({
          id: "call-list",
          clipRoots: () => [this.port.value],
        })}
      >
        <div class="list">
          ${this.tab ? html`<p class="description">${message(description)}</p>` : nothing}
          ${this.load === "failed" ? this.loadError() : nothing}
          ${this.tab === "recent" ? this.history() : nothing}
          ${this.tab === "contacts" ? this.contacts() : nothing}
        </div>
      </div>
      ${this.confirmation()}
    `;
  }

  private loadError() {
    const retry = message(copy.retry);
    return html`
      <p role="alert">
        ${message(copy.error)}
        <button
          class="button"
          ${this.hint("retry", retry)}
          @click=${() => this.refresh(this.load === "moreFailed")}
        >${inlineIcon("RefreshCw", "", "icon")}${retry}</button>
      </p>
    `;
  }

  private history() {
    if (!this.rows.length) return html`<p>${message(copy.empty)}</p>`;

    const names = new Map(
      this.groups.flatMap((group) =>
        group.bots.map((bot) => [bot.botId, bot.title] as const),
      ),
    );
    const days = callsByDay(this.rows);
    return html`
      ${repeat(
        days,
        (day) => day.from,
        ({ from, calls }, index) => {
          const partial =
            index === days.length - 1 && this.lastDayCount != null;
          const finished = partial
            ? (this.lastDayCount ?? 0)
            : calls.filter((c) => c.result).length;
          const total = partial
            ? finished + calls.filter((c) => !c.result).length
            : calls.length;
          const date = dayLabel(from);
          const label = message(copy.deleteDay, { date });
          return html`
        <section class="day">
          <h3>
            <span>${date} · ${count(total)}</span>
            <button
              class="tool"
              title=${label}
              aria-label=${label}
              ?disabled=${!finished}
              ${this.hint(`day:${from}`, label)}
              @click=${(e: Event) => this.askRemove(from, e.currentTarget as HTMLElement)}
            >${inlineIcon("Trash2", "", "icon")}</button>
          </h3>
          <div class="group">
            ${repeat(
              calls,
              (row) => row.callId,
              (row) =>
                this.recent(row, names.get(row.botId) || message(copy.newBot)),
            )}
          </div>
        </section>`;
        },
      )}
      ${this.load === "moreFailed" ? this.loadError() : this.cursor ? html`<div class="end" ${drawn(this.end)}></div>` : nothing}
    `;
  }

  private async askRemove(from: number, opener: HTMLElement) {
    const request: Removal = { from, ids: [], phase: "loading" };
    this.removal = request;
    this.performUpdate();
    this.confirm.value?.show({ opener });
    try {
      const ids = await finishedCalls(from);
      if (this.removal !== request) return;
      if (!ids.length) {
        this.confirm.value?.close();
        void this.refresh();
        return;
      }
      this.removal = { from, ids, phase: "ready" };
    } catch {
      if (this.removal === request)
        this.removal = { ...request, phase: "failed" };
    }
  }

  private async deleteDay() {
    const selected = this.removal;
    if (selected?.phase !== "ready") return;
    const deleting: Removal = { ...selected, phase: "deleting" };
    this.removal = deleting;
    const at = this.rows.findIndex((row) => selected.ids.includes(row.callId));
    try {
      await removeDay(selected.from, selected.ids);
    } catch {
      if (this.removal === deleting)
        this.removal = { ...selected, phase: "failed" };
      return;
    }
    if (this.removal !== deleting) return;
    this.confirm.value?.close(undefined, { focusOpener: false });
    await this.refresh();
    await this.updateComplete;
    if (!this.active || this.tab !== "recent") return;
    const next = this.rows[Math.min(at, this.rows.length - 1)];
    if (next) this.records.get(next.callId)?.focus();
    else void this.tabs.value?.focusChoice("recent");
  }

  private confirmation() {
    const current = this.removal;
    if (!current) return nothing;
    const date = new Intl.DateTimeFormat(displayLocale(), {
      dateStyle: "long",
    }).format(current.from);
    const title = current.ids.length
      ? message(copy.confirmDay, { date, count: count(current.ids.length) })
      : message(copy.deleteDay, { date });
    const busy = current.phase === "deleting";
    const cancel = message(copy.cancel);
    const remove = message(copy.delete);
    return html`<caffold-form-dialog danger
      ${drawn(this.confirm)}
      .keyboardId=${"delete-day"}
      .busy=${busy || current.phase === "loading"}
      .heading=${title}
      @cancel=${(e: Event) => {
        if (busy) e.preventDefault();
      }}
      @close=${() => {
        this.removal = null;
      }}
    >
      <p slot="description">${message(copy.deleteBody)}</p>
      ${current.phase === "failed" ? html`<p role="alert">${message(copy.deleteError)}</p>` : nothing}
      <button slot="actions" class="button" value="cancel" autofocus ?disabled=${busy}
        ${this.confirmHints.button({ id: "cancel", label: cancel, action: ACTION_HINT_ACTION.DIALOG_BUTTON })}
      >${inlineIcon("X", "", "icon")}${cancel}</button>
      <button slot="actions" class="button" data-emphasis="danger" ?disabled=${current.phase !== "ready"}
        ${this.confirmHints.button({ id: "delete", label: remove, action: ACTION_HINT_ACTION.DIALOG_BUTTON })}
        @click=${this.deleteDay}
      >${inlineIcon("Trash2", "", "icon")}${remove}</button>
    </caffold-form-dialog>`;
  }

  private recent(row: Call, title: string) {
    const info = [dateLabel(row.createdAt), resultLabel(row)]
      .filter(Boolean)
      .join(" · ");
    const dial = `${message(copy.call)} ${title}`;
    return html`
      <article>
        <button
          class="record"
          ${drawn(this.records.of(row.callId))}
          ${this.hint(row.callId, `${title} ${info}`)}
          @click=${(e: Event) => event(this, "detail", row.callId, e.currentTarget)}
        >
          <span class="top">
            <bdi>${title}</bdi>
            <span class="time">${info}</span>
            ${row.result ? nothing : inlineIcon("PhoneCall", message(copy.live), "icon")}
          </span>
          ${row.summary ? html`<span class="summary" dir="auto">${row.summary}</span>` : nothing}
        </button>
        ${
          row.result
            ? html`
          <button
            class="tool"
            ${this.hint(`call:${row.callId}`, dial)}
            title=${dial}
            aria-label=${dial}
            @click=${(e: Event) => event(this, "dial", row.botId, e.currentTarget)}
          >
            ${inlineIcon("Phone", "", "icon")}
          </button>
        `
            : nothing
        }
      </article>
    `;
  }

  private contacts() {
    const groups = this.groups.filter((group) => group.bots.length);
    if (!groups.length) {
      const create = message(copy.newBot);
      return html`
        <p>${message(copy.noBots)}</p>
        <button
          class="button"
          ${this.hint("new", create)}
          @click=${this.createBot}
        >${inlineIcon("Plus", "", "icon")}${create}</button>
      `;
    }

    return repeat(
      groups,
      (group) => group.workspaceId,
      (group) => html`
        <section>
          <h3><bdi>${group.name}</bdi></h3>
          <div class="group">
            ${repeat(
              group.bots,
              (bot) => bot.botId,
              (bot) => this.contact(bot),
            )}
          </div>
        </section>
      `,
    );
  }

  private contact(bot: ActiveBot) {
    const title = bot.title || message(copy.newBot);
    const active = taskThreadStatusType(bot) === "active";
    return html`
      <button
        class="contact"
        ${this.hint(bot.botId, `${message(copy.call)} ${title}`)}
        @click=${(e: Event) => event(this, "dial", bot.botId, e.currentTarget)}
      >
        <bdi>${title}</bdi>
        <span class="indicator">
          ${
            active
              ? html`<caffold-conversation-status-chip .task=${bot} staggered></caffold-conversation-status-chip>`
              : inlineIcon("Phone", message(copy.call), "icon")
          }
        </span>
      </button>
    `;
  }

  private createBot() {
    this.dispatchEvent(
      new CustomEvent("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: { route: { kind: "bots", new: true } },
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-call-list": CaffoldCallList;
  }
}
