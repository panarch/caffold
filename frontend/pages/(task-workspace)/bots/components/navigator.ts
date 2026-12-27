import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { type ActiveBot, getWorkspaces, type Workspace } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import {
  callTitle,
  VoiceEntry,
} from "#app/pages/(task-workspace)/voice-chat/model.js";
import "#app/keyboard-navigation/components/presentation.js";
import { directionalValue, isolateText, message } from "#app/localization.js";
import type { ParsedRoute } from "#app/navigation-routes.js";
import { formatRelativeAgePresentation } from "#app/pages/(task-workspace)/task-format.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import {
  type ScrollSurfacePull,
  ScrollSurfaces,
  scrollBackToTop,
} from "#app/scroll-scope.js";
import { focusedElement } from "#app/shadow-roots.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import { foldedGroups, mostPressing, storeFold } from "../../list-fold.js";
import { autoScrollDrag, preserveGroupPosition } from "../../list-reorder.js";
import type {
  LiveSubscription,
  WorkspaceLiveUpdates,
} from "../../live-updates.js";
import "#app/pages/(task-workspace)/components/(conversation)/conversation-status-chip.js";
import { taskStatusView } from "#app/pages/(task-workspace)/runtime-state.js";
import { unseenCompleteMark } from "../../unseen-complete.js";
import { BotListReorder, type BotMove } from "./navigator/reorder.js";
import { copy } from "./navigator.locale.js";
import "../../components/conversation-switcher-button.js";
import type { CaffoldConversationSwitcherButton } from "../../components/conversation-switcher-button.js";
import type { SwitcherList } from "../../components/conversation-switcher-dialog.js";
import "../../components/server-mark.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import clippedName from "../../component-styles/clipped-name.css.js";
import unseenComplete from "../../component-styles/unseen-complete.css.js";
import styles from "./navigator.css.js";

const ICON = "icon";
const ITEM_ICON = "icon item-icon";
const POINTER_DRAG_THRESHOLD_PX = 5;
const FOLDED_GROUPS_KEY = "caffold:bot-list-folded-groups";

type ReorderMode = "none" | BotMove["mode"];

function membership(groups: Workspace[] | null, botId?: string) {
  if (!botId) return;
  return groups?.find((group) => group.bots.some((bot) => bot.botId === botId))
    ?.workspaceId;
}

/** The ordered list of bots on this host. Only a fresh list establishes membership. */
@customElement("caffold-bot-navigator")
export class CaffoldBotNavigator extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".tool"),
    scopedStyle(buttonStyle, ".retry"),
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(unseenComplete, ".task-unseen-complete"),
    scopedStyle(clippedName, ".title"),
    styles,
  ];

  private readonly voiceEntry = new VoiceEntry(this);

  @property({ attribute: false }) accessor taskBlockedTitle: string | null =
    null;

  private readonly collapsed = foldedGroups(FOLDED_GROUPS_KEY);
  private selection?: string;

  private current: ParsedRoute | null = null;
  private readonly list = new DrawnRef<HTMLElement>(this);
  @state() private accessor workspaces: Workspace[] | null = null;
  @state() private accessor error = "";

  @state() private accessor reorderMode: ReorderMode = "none";
  @state() private accessor revealBots = false;
  @state() private accessor failedMove: string | null = null;
  private readonly reorder = new BotListReorder({
    groups: () => this.workspaces ?? [],
    setGroups: (groups) => {
      this.workspaces = groups;
    },
    refresh: () => this.refresh(),
    showOrder: (mode, failedTitle) => {
      this.failedMove = this.reorderMode === mode ? failedTitle : null;
      this.requestUpdate();
    },
    finished: (move, _, saved) => this.finishMove(move, saved),
  });

  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);

  private readonly keyboard = new KeyboardContexts(this);
  private readonly switcher = new DrawnRef<CaffoldConversationSwitcherButton>(
    this,
  );
  private readonly actionsToggle = new DrawnRef<HTMLButtonElement>(this);
  private readonly actionsMenu = new DrawnRef<HTMLDivElement>(this);

  private readonly groups = new DrawnRefs<HTMLElement>(this);
  private readonly rows = new DrawnRefs<HTMLElement>(this);
  private readonly handles = new DrawnRefs<HTMLButtonElement>(this);
  @state() private accessor announcement = "";
  @state() private accessor drop: {
    id: string;
    edge: "before" | "after";
  } | null = null;
  private drag: {
    id: string;
    handle: HTMLButtonElement;
    pointer: number;
    startX: number;
    startY: number;
  } | null = null;

  private read = 0;
  private subscription: LiveSubscription | null = null;
  private live: WorkspaceLiveUpdates | null = null;

  constructor() {
    super();
    this.addEventListener("keydown", (event) =>
      this.exitReorderOnEscape(event),
    );
  }

  activate(live: WorkspaceLiveUpdates) {
    this.live = live;
    if (this.subscription) {
      if (this.error) this.retry();
      return;
    }
    this.subscription = live.subscribeBotList({
      onEvent: (type, rows) => {
        if (type !== "bot-list-snapshot" || !Array.isArray(rows)) return;
        this.read++;
        this.accept(rows);
      },
      onError: (error, options) => {
        if (options?.closed || options?.exhausted) this.fail(error);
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

  takeSelection() {
    const selection = this.selection;
    this.selection = undefined;
    return selection;
  }

  created(bot: ActiveBot, name: string) {
    this.read++;
    const groups = this.workspaces ?? [];
    const match = groups.find((w) => w.workspaceId === bot.workspaceId);
    this.reveal(bot.workspaceId);

    if (!match) {
      this.accept([
        { workspaceId: bot.workspaceId, name, bots: [bot] },
        ...groups,
      ]);
    } else if (!match.bots.some((b) => b.botId === bot.botId)) {
      this.accept(
        groups.map((w) => (w === match ? { ...w, bots: [bot, ...w.bots] } : w)),
      );
    }
    void this.refresh();
  }

  get snapshot() {
    return this.workspaces;
  }

  // The Bots as the conversation switcher lists them.
  switcherList(): SwitcherList {
    let state: SwitcherList["state"] = this.error ? "failed" : "loading";
    if (this.workspaces) {
      state = "loaded";
    }
    return {
      state,
      conversations: (this.workspaces ?? []).flatMap(({ name, bots }) =>
        bots.map((bot) => ({
          id: bot.botId,
          title: bot.title || message(copy.newBot),
          place: name,
          pinned: false,
          recovery: false,
          thread: bot,
        })),
      ),
    };
  }

  set route(route: ParsedRoute | null) {
    if (this.current === route) return;
    if (route?.botId !== this.current?.botId) {
      this.reveal(membership(this.workspaces, route?.botId));
    }

    this.current = route;
    this.closeActionsPopover();
    this.setReorderMode("none", false);
    this.requestUpdate();
  }

  override disconnectedCallback() {
    this.closeActionsPopover();
    this.subscription?.close();
    this.subscription = null;
    this.read++;
    this.cancelDrag();
    super.disconnectedCallback();
  }

  actionHintScope(pull: ActionHintPull) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.reorderMode === "none"
        ? this.switcher.value?.actionHintScope(pull)
        : null,
    );
  }

  keyboardNavigationContexts() {
    return this.keyboard.contexts({
      actionHints: (pull) => this.hints.scope(pull),
    });
  }

  scrollSurfaceScope(pull: ScrollSurfacePull) {
    return {
      ...this.surfaces.scope({ ...pull, label: message(copy.bots) }),
      blocked: this.reorderMode !== "none",
    };
  }

  scrollToTop() {
    if (this.list.value) scrollBackToTop(this.list.value);
  }

  async refresh() {
    const read = ++this.read;
    try {
      const bots = await getWorkspaces();
      if (read !== this.read) return;
      this.accept(bots);
    } catch (error) {
      if (read === this.read) this.fail(error);
    }
  }

  protected override updated() {
    this.groups.prune();
    this.rows.prune();
    this.handles.prune();
  }

  override render() {
    const rows = this.workspaces;
    const reordering = this.reorderMode !== "none";
    const finish = message(
      this.reorderMode === "workspaces"
        ? copy.finishReorderingWorkspaces
        : copy.finishReorderingBots,
    );
    const actionsLabel = reordering ? finish : message(copy.botListActions);
    const popoverId = "bot-list-actions";
    // While reordering, the button shows the arrows its pressed look moves.
    const actionsIcon = reordering
      ? inlineIcon("ArrowDownUp", finish, ICON)
      : inlineIcon("Menu", actionsLabel, ICON);

    return html`
      <header>
        <caffold-server-mark></caffold-server-mark>
        <h2>${message(copy.bots)}</h2>
        <span class="actions">
          <caffold-conversation-switcher-button
            ${drawn(this.switcher)}
          ></caffold-conversation-switcher-button>
          <button
            ${drawn(this.actionsToggle)}
            ${this.hints.button({
              id: reordering
                ? `bot-list:reorder:finish:${this.reorderMode}`
                : "bot-list:actions:open",
              label: actionsLabel,
              action: reordering
                ? ACTION_HINT_ACTION.REORDER_FINISH
                : ACTION_HINT_ACTION.TASK_LIST_ACTIONS_OPEN,
            })}
            type="button"
            class="tool"
            aria-label=${actionsLabel}
            aria-pressed=${reordering}
            title=${actionsLabel}
            popovertarget=${popoverId}
            @click=${this.toggleActions}
          >${actionsIcon}</button>
          <div
            ${drawn(this.actionsMenu)}
            ${this.keyboard.popover({
              id: "bot-list:actions",
              label: message(copy.botListActions),
              sessionBound: true,
              when: !reordering,
            })}
            id=${popoverId}
            class="actions-popover"
            popover="auto"
            @beforetoggle=${returnPopoverFocus}
            role="group"
            aria-label=${message(copy.botListActions)}
            @caffold:keyboard-session-dismiss=${this.closeActionsPopover}
          >
            <button
              ${this.hints.button({
                id: "new-bot",
                label: message(copy.newBot),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                badgeAt: "center-end",
              })}
              type="button"
              title=${this.taskBlockedTitle ?? nothing}
              ?disabled=${this.taskBlockedTitle !== null}
              popovertarget=${popoverId}
              popovertargetaction="hide"
              @click=${this.add}
            >${inlineIcon("Plus", "", ITEM_ICON)}<span>${message(copy.newBot)}</span></button>
            <hr class="actions-divider">
            <button
              ${this.hints.button({
                id: "bots",
                label: message(copy.reorderBots),
                action: ACTION_HINT_ACTION.REORDER_SELECT,
                badgeAt: "center-end",
              })}
              type="button"
              data-reorder-mode="bots"
              popovertarget=${popoverId}
              popovertargetaction="hide"
              @click=${() => this.setReorderMode("bots")}
            >${inlineIcon("Bot", "", ITEM_ICON)}<span
              >${message(copy.reorderBots)}</span
            ></button>
            <button
              ${this.hints.button({
                id: "workspaces",
                label: message(copy.reorderWorkspaces),
                action: ACTION_HINT_ACTION.REORDER_SELECT,
                badgeAt: "center-end",
              })}
              type="button"
              data-reorder-mode="workspaces"
              popovertarget=${popoverId}
              popovertargetaction="hide"
              @click=${() => this.setReorderMode("workspaces")}
            >${inlineIcon("PanelsTopLeft", "", ITEM_ICON)}<span
              >${message(copy.reorderWorkspaces)}</span
            ></button>
            <caffold-keyboard-navigation-presentation
              ${this.keyboard.presentation()}
            ></caffold-keyboard-navigation-presentation>
          </div>
        </span>
      </header>
      <div
        class="list"
        ${drawn(this.list)}
        ${this.surfaces.surface({
          id: "list",
          when: !reordering,
          clipRoots: () => [this, this.list.value],
        })}
      >
        ${this.pageRow("calendar", message(copy.calendar), "CalendarDays")}
        ${this.voiceEntry.visible ? this.pageRow("voiceChat", callTitle(), "AudioLines") : nothing}
        <hr class="calendar-divider">
        ${this.error ? this.loadError() : nothing}
        ${this.failedMove === null ? nothing : this.moveError(this.failedMove)}
        ${rows?.length === 0 ? html`<p>${message(copy.empty)}</p>` : nothing}
        ${repeat(
          rows ?? [],
          (w) => w.workspaceId,
          (w, i) => this.group(w, i),
        )}
        <span class="sr-only" aria-live="polite">${this.announcement}</span>
      </div>
    `;
  }

  // Both pages sit above the workspaces and outside their order.
  private pageRow(page: "calendar" | "voiceChat", label: string, icon: string) {
    return html`<button
      ${this.hints.button({
        id: page,
        label,
        action: ACTION_HINT_ACTION.SECTION_OPEN,
      })}
      type="button" class=${page === "calendar" ? "row page calendar" : "row page voice-chat"}
      aria-current=${this.current?.[page] ? "page" : nothing}
      ?disabled=${this.reorderMode !== "none"}
      @click=${() => this.open({ kind: "bots", [page]: true })}
    >${inlineIcon(icon, "", "group-icon")}<span class="title">${label}</span></button>`;
  }

  private loadError() {
    return html`<div class="load-error" role="alert">
      <p>${this.error}</p>
      <button class="retry" type="button" @click=${this.retry}>
        ${inlineIcon("RefreshCw", "", "icon")}${message(copy.retry)}
      </button>
    </div>`;
  }

  private moveError(title: string) {
    return html`<div class="reorder-error" role="alert">
      <span aria-hidden="true">${message(copy.moveNotSaved)}</span>
      <span class="sr-only">${message(copy.orderRestored, {
        subjectTitle: directionalValue(title),
      })}</span>
    </div>`;
  }

  private group(group: Workspace, index: number) {
    const { workspaceId, bots } = group;
    const sorting = this.reorderMode === "workspaces";
    const folded = bots.length > 0 && this.collapsed.has(workspaceId);

    return html`
      <section
        ${drawn(this.groups.of(workspaceId))}
        ?data-folded=${folded || sorting}
        ?data-reveal=${this.revealBots}
      >
        ${sorting ? this.reorderRow(group, index) : this.workspaceHeader(group, folded)}
        ${folded || sorting ? nothing : this.members(bots)}
      </section>
    `;
  }

  private members(bots: ActiveBot[]) {
    return html`<div class="members">
      ${
        bots.length
          ? repeat(
              bots,
              (bot) => bot.botId,
              (bot, position) => this.row(bot, position),
            )
          : html`<p>${message(copy.workspaceEmpty)}</p>`
      }
    </div>`;
  }

  private workspaceHeader(group: Workspace, folded: boolean) {
    const { workspaceId: id, name, bots } = group;
    const fold = `${message(folded ? copy.expand : copy.collapse)} ${isolateText(name)}`;

    const chevron = bots.length
      ? inlineIcon(folded ? "ChevronRight" : "ChevronDown", "", "group-chevron")
      : nothing;
    const title = html`${inlineIcon("PanelsTopLeft", "", "group-icon")}<span class="group-title"
      ><bdi class="workspace">${name}</bdi>${chevron}</span
    >`;

    const select = bots.length
      ? html`<button
          ${this.hints.disclosure({
            id: `fold:${id}`,
            label: fold,
            action: ACTION_HINT_ACTION.DISCLOSURE_TOGGLE,
          })}
          class="group-start" type="button" title=${name}
          aria-label=${fold} aria-expanded=${String(!folded)}
          ?disabled=${this.reorder.pending}
          @click=${() => this.setFold(id, !folded)}
        >${title}</button>`
      : html`<div class="group-start" title=${name}>${title}</div>`;

    return html`
      <div class="group">
        ${select}
        ${this.reorderMode === "none" ? this.marks(group, folded) : nothing}
      </div>
    `;
  }

  private marks({ workspaceId: id, name, bots }: Workspace, folded: boolean) {
    const selected = !this.current?.botId && this.current?.workspaceId === id;
    const create = message(copy.newBotIn, { label: directionalValue(name) });

    return html`
      <span class="group-end">
        ${folded ? this.foldedMark(bots) : nothing}
        <button
          ${this.hints.button({
            id: `add:${id}`,
            label: create,
            action: ACTION_HINT_ACTION.SECTION_OPEN,
          })}
          class="section-open" type="button" title=${create} aria-label=${create}
          aria-current=${selected ? "page" : "false"}
          @click=${() => this.open({ kind: "bots", workspaceId: id, new: true })}
        >${inlineIcon("Plus", "", "section-open-icon")}</button>
      </span>
    `;
  }

  private foldedMark(bots: ActiveBot[]) {
    const bot =
      mostPressing(bots) ??
      bots.find((bot) => bot.unseen && bot.botId !== this.current?.botId);
    return bot ? this.activity(bot) : nothing;
  }

  private setFold(id: string, folded: boolean) {
    if (folded) this.collapsed.add(id);
    else this.collapsed.delete(id);

    storeFold(FOLDED_GROUPS_KEY, id, folded);
    this.requestUpdate();
  }

  private reveal(id?: string) {
    if (id && this.collapsed.has(id)) this.setFold(id, false);
  }

  private row(bot: ActiveBot, index: number) {
    if (this.reorderMode === "bots") return this.reorderRow(bot, index);

    const id = bot.botId;
    const title = bot.title || message(copy.newBot);
    return html`<button
      ${this.hints.button({
        id: `open:${id}`,
        label: title,
        action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
      })}
      type="button" class="row open"
      aria-current=${id === this.current?.botId ? "page" : nothing}
      title=${title} @click=${() => this.open({ kind: "bots", botId: id })}
    >
      <bdi class="title">${title}</bdi>
      <span class="indicators">${this.activity(bot)}</span>
    </button>`;
  }

  private reorderRow(item: Workspace | ActiveBot, index: number) {
    const member = "botId" in item;
    const id = member ? item.botId : item.workspaceId;
    const title = member ? item.title || message(copy.newBot) : item.name;
    const label = member
      ? message(copy.move, { title: directionalValue(title) })
      : message(copy.reorderLabel, { label: directionalValue(title) });
    const handle = this.handle(id, label, index);

    return html`<div
      ${drawn(this.rows.of(id))}
      class=${member ? "row" : "group"}
      aria-current=${member && id === this.current?.botId ? "page" : nothing}
      title=${title}
      ?data-dragging=${this.drop && this.drag?.id === id}
      data-drop=${this.drop?.id === id ? this.drop.edge : nothing}
    >
      ${
        member
          ? html`<bdi class="title">${title}</bdi>
            <span class="indicators reorder-slot">${handle}</span>`
          : html`<div class="group-start">
            ${inlineIcon("PanelsTopLeft", "", "group-icon")}
            <span class="group-title"><bdi class="group-label">${title}</bdi></span>
          </div>${handle}`
      }
    </div>`;
  }

  private handle(id: string, label: string, index: number) {
    return html`<button
      ${drawn(this.handles.of(id))}
      ${this.hints.reorderHandle({ id: `move:${id}`, label, action: ACTION_HINT_ACTION.REORDER_HANDLE_FOCUS })}
      type="button" class="handle" aria-label=${label} title=${label}
      ?disabled=${this.reorder.pending}
      @keydown=${(event: KeyboardEvent) => this.moveWithKeyboard(event, id, index)}
      @pointerdown=${(event: PointerEvent) => this.startDrag(event, id)}
      @pointermove=${this.previewDrop}
      @pointerup=${this.finishDrop}
      @pointercancel=${this.cancelDrag}
      @lostpointercapture=${this.cancelDrag}
    >${inlineIcon("Grip", "", "handle-icon")}</button>`;
  }

  private activity(bot: ActiveBot) {
    if (taskStatusView(bot)) {
      return html`<caffold-conversation-status-chip class="meta" .task=${bot} staggered></caffold-conversation-status-chip>`;
    }
    if (bot.unseen && bot.botId !== this.current?.botId) {
      return unseenCompleteMark(bot.taskId, "meta");
    }
    const ms = bot.lastCompletedMs ?? bot.updatedMs;
    const age = formatRelativeAgePresentation(ms);
    return html`<time class="meta" dir="ltr" aria-label=${age.label}>${age.text}</time>`;
  }

  private add(event: Event) {
    event.stopPropagation();
    if (this.taskBlockedTitle !== null) return;

    this.closeActionsPopover();
    this.selection =
      this.current?.workspaceId ??
      membership(this.workspaces, this.current?.botId) ??
      this.workspaces?.[0]?.workspaceId;
    this.open({ kind: "bots", new: true });
  }

  private accept(rows: Workspace[]) {
    const order = (items: Workspace[] | null) =>
      items
        ?.flatMap((w) => [w.workspaceId, ...w.bots.map((b) => b.botId)])
        .join("/");
    if (this.drag && order(rows) !== order(this.workspaces)) this.cancelDrag();

    // Only an arriving selection opens a group. A live update to the
    // current Bot leaves a deliberate fold alone.
    const botId = this.current?.botId;
    const next = membership(rows, botId);
    if (next !== membership(this.workspaces, botId)) this.reveal(next);

    this.workspaces = rows;
    this.reorder.reapply();
    this.error = "";
    this.dispatchEvent(
      new CustomEvent("caffold:bot-list-change", { detail: rows }),
    );
  }

  private fail(error: unknown) {
    this.error = (error as Error).message;
    this.dispatchEvent(new Event("caffold:bot-list-error"));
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

  private toggleActions(event: Event) {
    event.stopPropagation();
    if (this.reorderMode === "none") return;

    event.preventDefault();
    this.setReorderMode("none");
  }

  private setReorderMode(mode: ReorderMode, restoreFocus = true) {
    if (mode === this.reorderMode) return;
    const focused = focusedElement();
    const handleHadFocus =
      focused instanceof HTMLButtonElement &&
      focused.getRootNode() === this.renderRoot &&
      focused.classList.contains("handle");

    const groups = (this.workspaces ?? []).flatMap(
      (group) => this.groups.get(group.workspaceId) ?? [],
    );
    preserveGroupPosition(this.list.value, groups);
    this.cancelDrag();
    this.revealBots =
      this.reorderMode === "workspaces" && mode === "none" && restoreFocus;
    this.reorderMode = mode;
    this.announcement = "";
    this.failedMove = null;

    if (mode === "none" && restoreFocus && handleHadFocus) {
      queueMicrotask(() => this.actionsToggle.value?.focus());
    }
  }

  private exitReorderOnEscape(event: KeyboardEvent) {
    if (
      this.reorderMode === "none" ||
      event.defaultPrevented ||
      event.key !== "Escape" ||
      event.isComposing ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.setReorderMode("none");
  }

  private closeActionsPopover() {
    const popover = this.actionsMenu.value;
    if (!popover?.matches(":popover-open")) {
      return;
    }
    try {
      popover.hidePopover();
    } catch {
      // A parent transition may already have detached the retained shell.
    }
  }

  private peers(id: string) {
    const groups = this.workspaces ?? [];
    if (this.reorderMode === "workspaces") {
      return groups.map((group) => ({
        id: group.workspaceId,
        title: group.name,
      }));
    }

    const group = groups.find((space) =>
      space.bots.some((bot) => bot.botId === id),
    );
    return (
      group?.bots.map((bot) => ({
        id: bot.botId,
        title: bot.title || message(copy.newBot),
      })) ?? []
    );
  }

  private moveWithKeyboard(event: KeyboardEvent, id: string, index: number) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    event.stopPropagation();
    if (this.drag || this.reorder.pending || this.reorderMode === "none")
      return;

    const rows = this.peers(id);
    const up = event.key === "ArrowUp";
    if (!rows[index + (up ? -1 : 1)]) {
      this.announcement = message(
        up ? copy.labelAlreadyFirst : copy.labelAlreadyLast,
        {
          label: directionalValue(rows[index].title),
        },
      );
      return;
    }

    const beforeId = up ? rows[index - 1].id : (rows[index + 2]?.id ?? null);
    void this.reorder.move({ mode: this.reorderMode, id, beforeId });
  }

  private startDrag(event: PointerEvent, id: string) {
    if (
      this.reorder.pending ||
      !event.isPrimary ||
      event.button !== 0 ||
      this.drag
    )
      return;
    const handle = this.handles.get(id);
    if (!handle) return;
    handle.focus({ preventScroll: true });
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      return;
    }
    this.drag = {
      id,
      handle,
      pointer: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
  }

  // The same insertion line follows a finger or mouse. Ignore the moving
  // row when choosing the insertion point, as the server does.
  private previewDrop(event: PointerEvent) {
    const drag = this.drag;
    if (!drag || drag.pointer !== event.pointerId || !this.workspaces) return;
    if (
      !this.drop &&
      Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <
        POINTER_DRAG_THRESHOLD_PX
    )
      return;
    event.preventDefault();
    const others = this.peers(drag.id).filter((row) => row.id !== drag.id);
    const before = others.find(({ id }) => {
      const rect = this.rows.get(id)?.getBoundingClientRect();
      return rect && event.clientY < rect.top + rect.height / 2;
    });

    const target = before ?? others.at(-1);
    if (target)
      this.drop = { id: target.id, edge: before ? "before" : "after" };
    autoScrollDrag(this.list.value, event.clientY);
  }

  private finishDrop(event: PointerEvent) {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointer) return;
    const drop = this.drop;
    this.cancelDrag();
    if (!drop || this.reorderMode === "none") return;

    void this.reorder.move({
      mode: this.reorderMode,
      id: drag.id,
      beforeId: drop.edge === "before" ? drop.id : null,
    });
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

  private async finishMove(move: BotMove, saved: boolean) {
    this.requestUpdate();
    if (this.reorderMode !== move.mode) return;

    const rows = this.peers(move.id);
    const index = rows.findIndex((row) => row.id === move.id);
    if (saved && index >= 0) {
      this.announcement = message(copy.moved, {
        title: directionalValue(rows[index].title),
        position: index + 1,
        length: rows.length,
      });
    }

    await this.updateComplete;
    if (this.reorderMode === move.mode) {
      const target = this.handles.get(move.id) ?? this.actionsToggle.value;
      target?.focus();
    }
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:bot-list-change": CustomEvent<Workspace[]>;
  }

  interface HTMLElementTagNameMap {
    "caffold-bot-navigator": CaffoldBotNavigator;
  }
}
