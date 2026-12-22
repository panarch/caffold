import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { type ActiveBot, getBots, reorderBot } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { directionalValue, message } from "#app/localization.js";
import type { ParsedRoute } from "#app/navigation-routes.js";
import { formatRelativeAgePresentation } from "#app/pages/(task-workspace)/task-format.js";
import { scopedStyle } from "#app/scoped-style.js";
import {
  type ScrollSurfacePull,
  ScrollSurfaces,
  scrollBackToTop,
} from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import type {
  LiveSubscription,
  WorkspaceLiveUpdates,
} from "../../live-updates.js";
import "#app/pages/(task-workspace)/components/(conversation)/conversation-status-chip.js";
import { taskStatusView } from "#app/pages/(task-workspace)/runtime-state.js";
import { copy } from "./navigator.locale.js";
import "../../components/server-mark.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./navigator.css.js";

const POINTER_DRAG_THRESHOLD_PX = 5;

/** The ordered list of bots on this host. Only a fresh list establishes membership. */
@customElement("caffold-bot-navigator")
export class CaffoldBotNavigator extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".tool"),
    scopedStyle(buttonStyle, ".retry"),
    scopedStyle(actionIcon, ".icon"),
    styles,
  ];

  private current: ParsedRoute | null = null;
  private readonly list = new DrawnRef<HTMLElement>(this);
  @state() private accessor bots: ActiveBot[] | null = null;
  @state() private accessor reordering = false;
  @state() private accessor saving = false;
  @state() private accessor error = "";
  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);

  private readonly toggle = new DrawnRef<HTMLButtonElement>(this);
  private readonly rows = new DrawnRefs<HTMLElement>(this);
  private readonly handles = new DrawnRefs<HTMLButtonElement>(this);
  @state() private accessor announcement = "";
  @state() private accessor drop: {
    id: string;
    edge: "before" | "after";
    index: number;
  } | null = null;
  private drag: {
    id: string;
    handle: HTMLButtonElement;
    pointer: number;
    startY: number;
  } | null = null;

  private read = 0;
  private subscription: LiveSubscription | null = null;
  private live: WorkspaceLiveUpdates | null = null;

  activate(live: WorkspaceLiveUpdates) {
    this.live = live;
    if (this.subscription) return;
    this.subscription = live.subscribeBotList({
      onEvent: (type, rows) => {
        if (type !== "bot-list-snapshot" || !Array.isArray(rows)) return;
        this.read++;
        this.accept(rows);
      },
      onError: (error, options) => {
        if (options?.closed || options?.exhausted)
          this.error = (error as Error).message;
      },
      onResume: () => void this.refresh(),
    });
    void this.refresh();
  }

  private retry() {
    this.live?.retry();
    this.subscription?.retry();
    void this.refresh();
  }

  private accept(rows: ActiveBot[]) {
    if (
      this.drag &&
      (this.bots?.length !== rows.length ||
        this.bots.some((row, i) => row.botId !== rows[i]?.botId))
    )
      this.cancelDrag();
    this.bots = rows;
    if (rows.length < 2) this.reordering = false;
    this.error = "";
    this.dispatchEvent(
      new CustomEvent("caffold:bot-list-change", { detail: rows }),
    );
  }

  created(bot: ActiveBot) {
    this.read++;
    if (!this.bots?.some((row) => row.botId === bot.botId))
      this.accept([bot, ...(this.bots ?? [])]);
    void this.refresh();
  }

  get snapshot() {
    return this.bots;
  }

  set route(route: ParsedRoute | null) {
    if (this.current === route) return;
    this.current = route;
    this.reordering = false;
    this.announcement = "";
    this.cancelDrag();
    this.requestUpdate();
  }

  override disconnectedCallback() {
    this.subscription?.close();
    this.subscription = null;
    this.read++;
    this.cancelDrag();
    super.disconnectedCallback();
  }

  actionHintScope(pull: ActionHintPull) {
    return this.hints.scope(pull);
  }

  scrollSurfaceScope(pull: ScrollSurfacePull) {
    return this.surfaces.scope({ ...pull, label: message(copy.bots) });
  }

  scrollToTop() {
    if (this.list.value) scrollBackToTop(this.list.value);
  }

  async refresh() {
    const read = ++this.read;
    try {
      const bots = await getBots();
      if (read !== this.read) return;
      this.accept(bots);
    } catch (error) {
      if (read === this.read) this.error = (error as Error).message;
    }
  }

  override render() {
    const rows = this.bots;
    const reorder = message(copy.reorder);
    const create = message(copy.newBot);
    return html`
      <header>
        <caffold-server-mark></caffold-server-mark>
        <h2>${message(copy.bots)}</h2>
        <span class="actions">
          <button
            ${drawn(this.toggle)}
            ${this.hints.button({ id: "reorder", label: reorder, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
            type="button" class="tool" aria-label=${reorder} title=${reorder}
            aria-pressed=${this.reordering} ?disabled=${!rows || rows.length < 2}
            @click=${this.toggleOrder}
          >${inlineIcon("ArrowDownUp", "", "icon")}</button>
          <button
            ${this.hints.button({ id: "newBot", label: create, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
            type="button" class="tool" aria-label=${create} title=${create}
            @click=${() => this.open({ kind: "bots", new: true })}
          >${inlineIcon("Plus", "", "icon")}</button>
        </span>
      </header>
      <div class="list" ${drawn(this.list)} ${this.surfaces.surface({ id: "list", clipRoots: () => [this] })}
        @keydown=${this.exitOrder}>
        ${this.error ? html`<div class="load-error" role="alert"><p>${this.error}</p><button class="retry" type="button" @click=${this.retry}>${inlineIcon("RefreshCw", "", "icon")}${message(copy.retry)}</button></div>` : nothing}
        ${rows?.length === 0 ? html`<p>${message(copy.empty)}</p>` : nothing}
        ${repeat(
          rows ?? [],
          (bot) => bot.botId,
          (bot, index) => this.row(bot, index),
        )}
        <span class="sr-only" aria-live="polite">${this.announcement}</span>
      </div>
    `;
  }

  private row(bot: ActiveBot, index: number) {
    const id = bot.botId;
    const title = bot.title || message(copy.newBot);
    const current = id === this.current?.botId ? "page" : nothing;
    const name = html`<span class="title"><bdi>${title}</bdi></span>`;

    if (!this.reordering) {
      return html`<button
        ${this.hints.button({ id: `open:${id}`, label: title, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
        type="button" class="row open" aria-current=${current}
        title=${title} @click=${() => this.open({ kind: "bots", botId: id })}
      >${name}<span class="indicators">${this.activity(bot)}</span></button>`;
    }

    const label = message(copy.move, { title: directionalValue(title) });
    return html`<div
      ${drawn(this.rows.of(id))}
      class="row" aria-current=${current} title=${title}
      ?data-dragging=${this.drop && this.drag?.id === id}
      data-drop=${this.drop?.id === id ? this.drop.edge : nothing}
    >
      ${name}
      <span class="indicators reorder-slot">
        <button
          ${drawn(this.handles.of(id))}
          ${this.hints.reorderHandle({ id: `move:${id}`, label, action: ACTION_HINT_ACTION.REORDER_HANDLE_FOCUS })}
          type="button" class="handle" aria-label=${label} title=${label}
          ?disabled=${this.saving}
          @keydown=${(event: KeyboardEvent) => this.moveWithKeyboard(event, id, index)}
          @pointerdown=${(event: PointerEvent) => this.startDrag(event, id)}
          @pointermove=${this.previewDrop}
          @pointerup=${this.finishDrop}
          @pointercancel=${this.cancelDrag}
          @lostpointercapture=${this.cancelDrag}
        >${inlineIcon("Grip", "", "handle-icon")}</button>
      </span>
    </div>`;
  }

  private activity(bot: ActiveBot) {
    if (taskStatusView(bot)) {
      return html`<caffold-conversation-status-chip class="meta" .task=${bot} staggered></caffold-conversation-status-chip>`;
    }
    if (bot.unseen && bot.botId !== this.current?.botId) {
      const label = message(copy.completedNotViewed);
      return html`<span class="meta unseen" title=${label} aria-label=${label}></span>`;
    }
    const ms = bot.lastCompletedMs ?? bot.updatedMs;
    const age = formatRelativeAgePresentation(ms);
    return html`<time class="meta" dir="ltr" aria-label=${age.label}>${age.text}</time>`;
  }

  private open(route: ParsedRoute) {
    this.dispatchEvent(
      new CustomEvent("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: { route },
      }),
    );
  }

  private toggleOrder() {
    this.cancelDrag();
    this.reordering = !this.reordering;
    this.announcement = "";
  }

  private exitOrder(event: KeyboardEvent) {
    if (event.key !== "Escape" || !this.reordering) return;
    event.stopPropagation();
    event.preventDefault();
    this.toggleOrder();
    this.toggle.value?.focus();
  }

  private moveWithKeyboard(event: KeyboardEvent, id: string, index: number) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    event.stopPropagation();
    if (this.drag) return;
    const next = index + (event.key === "ArrowUp" ? -1 : 1);
    if (this.bots?.[next]) void this.move(id, next);
  }

  private startDrag(event: PointerEvent, id: string) {
    if (this.saving || !event.isPrimary || event.button !== 0 || this.drag)
      return;
    const handle = this.handles.get(id);
    if (!handle) return;
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    this.drag = { id, handle, pointer: event.pointerId, startY: event.clientY };
  }

  // The same insertion line follows a finger or mouse. Ignore the moving
  // row when choosing the insertion point, as the server does.
  private previewDrop(event: PointerEvent) {
    const drag = this.drag;
    if (!drag || drag.pointer !== event.pointerId || !this.bots) return;
    if (
      !this.drop &&
      Math.abs(event.clientY - drag.startY) < POINTER_DRAG_THRESHOLD_PX
    )
      return;
    const others = this.bots.filter((bot) => bot.botId !== drag.id);
    if (!others.length) return;
    for (const [index, bot] of others.entries()) {
      const rect = this.rows.get(bot.botId)?.getBoundingClientRect();
      if (rect && event.clientY < rect.top + rect.height / 2) {
        this.drop = { id: bot.botId, edge: "before", index };
        return;
      }
    }
    this.drop = {
      id: others[others.length - 1].botId,
      edge: "after",
      index: others.length,
    };
  }

  private finishDrop(event: PointerEvent) {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointer) return;
    this.previewDrop(event);
    const drop = this.drop;
    this.cancelDrag();
    if (drop) void this.move(drag.id, drop.index);
  }

  private cancelDrag(event?: PointerEvent) {
    const drag = this.drag;
    if (!drag || (event && drag.pointer !== event.pointerId)) return;
    this.drag = null;
    this.drop = null;
    if (drag.handle.hasPointerCapture(drag.pointer)) {
      drag.handle.releasePointerCapture(drag.pointer);
    }
  }

  private async move(id: string, index: number) {
    const rows = this.bots;
    if (
      this.saving ||
      !this.reordering ||
      !rows?.[index] ||
      rows[index].botId === id
    )
      return;

    const before =
      rows.filter((item) => item.botId !== id)[index]?.botId ?? null;
    const origin = this.current;
    this.saving = true;
    try {
      await reorderBot(id, before);
      if (origin !== this.current) return;
      await this.refresh();
      const position = this.bots?.findIndex((row) => row.botId === id) ?? -1;
      const bot = this.bots?.[position];
      if (bot && this.bots && origin === this.current && this.reordering) {
        this.announcement = message(copy.moved, {
          title: directionalValue(bot.title || message(copy.newBot)),
          position: position + 1,
          length: this.bots.length,
        });
      }
    } catch (error) {
      if (this.current === origin) this.error = (error as Error).message;
    } finally {
      this.saving = false;
      await this.updateComplete;
      if (origin === this.current && this.reordering)
        this.handles.get(id)?.focus();
    }
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:bot-list-change": CustomEvent<ActiveBot[]>;
  }

  interface HTMLElementTagNameMap {
    "caffold-bot-navigator": CaffoldBotNavigator;
  }
}
