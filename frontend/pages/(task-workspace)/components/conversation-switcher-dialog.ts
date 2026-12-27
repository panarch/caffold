import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { TaskThreadStatus } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { directionalValue, message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import "#components/segmented-control.js";
import type {
  CaffoldSegmentedControl,
  SegmentedControlIntentDetail,
} from "#components/segmented-control.js";
import { mostPressing } from "../list-fold.js";
import { taskStatusKey, taskStatusView } from "../runtime-state.js";
import { formatRelativeAgePresentation } from "../task-format.js";
import { unseenCompleteMark } from "../unseen-complete.js";
import "./(conversation)/conversation-status-chip.js";
import { copy } from "./conversation-switcher-dialog.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import clippedName from "../component-styles/clipped-name.css.js";
import unseenComplete from "../component-styles/unseen-complete.css.js";
import styles from "./conversation-switcher-dialog.css.js";

export const CONVERSATION_SWITCHER_SELECT_EVENT =
  "caffold:conversation-switcher-select";

export type SwitcherTab = "bots" | "tasks";

// One Task or Bot as its list hands it over.
export interface SwitcherConversation {
  // The Task or Bot the row opens.
  id: string;
  title: string;
  // The Section or workspace that holds it.
  place: string;
  pinned: boolean;
  recovery: boolean;
  thread: {
    taskId: string;
    threadStatus: TaskThreadStatus;
    backgroundWork: boolean;
    unseen: boolean;
    lastCompletedMs: number | null;
    recencyMs?: number | null;
    updatedMs: number;
  };
}

export interface SwitcherList {
  state: "loading" | "failed" | "loaded";
  conversations: SwitcherConversation[];
}

// Both lists as their navigators hold them, and the Task or Bot open now.
export interface ConversationSwitcherSnapshot {
  bots: SwitcherList;
  tasks: SwitcherList;
  openId: string;
}

// The conversation a person picked, and whether it opens as a recovery.
export interface ConversationSwitcherSelectDetail {
  tab: SwitcherTab;
  id: string;
  recovery: boolean;
}

// A tab's list in the order taken when the dialog opened, and the
// conversations that were pinned then.
interface HeldList {
  state: SwitcherList["state"];
  order: string[];
  pinnedAtOpen: ReadonlySet<string>;
  conversations: ReadonlyMap<string, SwitcherConversation>;
}

const TABS: readonly SwitcherTab[] = ["bots", "tasks"];

/**
 * A modal list of the Bots and the active Tasks, one tab each. A tab lists its
 * pinned conversations first, then the rest. Each part starts with the ones
 * that have not finished a turn yet, then the most recently finished.
 *
 * The navigators' order is the one a person arranged by hand, so it cannot
 * also answer "which conversation moved last". This dialog is that second
 * order over the same conversations the navigators already hold.
 *
 * The order is taken when the dialog opens and does not move while it is
 * open. Rows and tabs keep receiving status changes, because the reason to
 * come here is usually that something finished.
 */
@customElement("caffold-conversation-switcher-dialog")
export class CaffoldConversationSwitcherDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".switcher-close"),
    scopedStyle(actionIcon, ".switcher-close-icon"),
    scopedStyle(unseenComplete, ".task-unseen-complete"),
    scopedStyle(clippedName, ".switcher-row-title"),
    styles,
  ];

  private tab: SwitcherTab = "bots";
  private openId = "";
  private lists: Record<SwitcherTab, HeldList> = {
    bots: takeList(),
    tasks: takeList(),
  };

  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly modal = new DrawnRef<HTMLDialogElement>(this);
  private readonly tabs = new DrawnRef<CaffoldSegmentedControl>(this);
  private readonly scrollports = new DrawnRefs<HTMLDivElement>(this);
  private readonly items = new DrawnRefs<HTMLLIElement>(this);

  /** Show both lists from the top, starting on the given tab. */
  open(
    { bots, tasks, openId }: ConversationSwitcherSnapshot,
    tab: SwitcherTab,
  ) {
    const dialog = this.dialog;
    if (!dialog || dialog.open) {
      return false;
    }
    this.tab = tab;
    this.openId = openId;
    this.lists = { bots: takeList(bots), tasks: takeList(tasks) };
    this.draw();
    // The opening focus goes to the list, which is marked `autofocus`. On a
    // row, Safari would show it even after a tap or click, as if that
    // conversation were chosen.
    dialog.showModal();
    // A closed dialog keeps its scroll offsets, and the conversation that just
    // finished is the reason to open this one.
    for (const each of TABS) {
      (this.scrollports.get(each) as HTMLDivElement).scrollTop = 0;
    }
    return true;
  }

  close() {
    const dialog = this.dialog;
    if (!dialog?.open) {
      return false;
    }
    dialog.close();
    return true;
  }

  /**
   * Take a newer snapshot without disturbing the order this dialog is showing.
   *
   * A conversation that left the snapshot leaves its list; the rest keep their
   * row, their place, and their Action Hint code. The one snapshot that may
   * still set a tab's order is its first loaded one, because a list that had
   * not arrived has no order to protect yet.
   */
  updateLists({ bots, tasks, openId }: ConversationSwitcherSnapshot) {
    if (!this.dialog?.open) {
      return false;
    }
    this.openId = openId;
    this.lists = {
      bots: refreshList(this.lists.bots, bots),
      tasks: refreshList(this.lists.tasks, tasks),
    };
    this.draw();
    return true;
  }

  keyboardNavigationContexts() {
    return this.keyboard.contexts({
      actionHints: (pull) => this.actionHintScope(pull),
      scroll: (pull) => this.surfaces.scope(pull),
    });
  }

  private actionHintScope(pull: ActionHintPull) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.tabs.value?.actionHintScope({
        ...pull,
        scopeId: `${pull.scopeId}:tabs`,
        actionId: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        continuesSession: true,
      }),
    );
  }

  protected override updated() {
    this.tabs.value?.setSnapshot({
      label: message(copy.conversationType),
      selected: this.tab,
      choices: [
        { value: "bots", label: message(copy.bots), icon: "Bot" },
        { value: "tasks", label: message(copy.tasks), icon: "ListTodo" },
      ],
    });
  }

  override render() {
    const closeLabel = message(copy.closeConversationSwitcher);
    const closeIcon = inlineIcon("X", closeLabel, "switcher-close-icon");

    return html`
      <dialog
        ${drawn(this.modal)}
        ${this.keyboard.modal({ id: "conversation-switcher", sessionBound: true })}
        closedby="any"
        aria-labelledby="conversation-switcher-title"
        @caffold:keyboard-session-dismiss=${this.close}
      >
        <article class="switcher-card">
          <header class="switcher-header">
            <h2 id="conversation-switcher-title" class="switcher-title"
              >${message(copy.switchConversation)}</h2
            >
            <form method="dialog" class="switcher-close-form">
              <button
                ${this.hints.button({
                  id: "close",
                  label: closeLabel,
                  action: ACTION_HINT_ACTION.DIALOG_BUTTON,
                })}
                type="submit"
                class="switcher-close"
                aria-label=${closeLabel}
                title=${closeLabel}
              >${closeIcon}</button>
            </form>
          </header>
          <caffold-segmented-control
            ${drawn(this.tabs)}
            class="switcher-tabs"
            @caffold:segmented-control-intent=${this.chooseTab}
          >${TABS.map((tab) => this.tabMark(tab))}</caffold-segmented-control>
          <div class="switcher-lists">${TABS.map((tab) => this.listTemplate(tab))}</div>
        </article>
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </dialog>
    `;
  }

  private draw() {
    this.requestUpdate();
    this.performUpdate();
  }

  // Both lists are laid out, one over the other, so the dialog stays as tall as
  // the longer one whichever is shown.
  private listTemplate(tab: SwitcherTab) {
    const list = this.lists[tab];
    const shown = tab === this.tab;
    const rows = conversationsOf(list);
    const pinned = rows.filter(({ id }) => list.pinnedAtOpen.has(id));
    const others = rows.filter(({ id }) => !list.pinnedAtOpen.has(id));

    return html`<div
      ${drawn(this.scrollports.of(tab))}
      ${this.surfaces.surface({
        id: tab,
        label: () =>
          message(tab === "bots" ? copy.recentBots : copy.recentTasks),
        when: shown,
        clipRoots: () => [this.scrollports.get(tab)],
      })}
      class="switcher-scroll"
      data-switcher-tab=${tab}
      ?data-shown=${shown}
      tabindex="-1"
      ?autofocus=${shown}
    >
      <ul class="switcher-list">${repeat(
        pinned,
        ({ id }) => id,
        (conversation) => this.rowTemplate(tab, conversation),
      )}${
        pinned.length && others.length
          ? html`<li class="switcher-divider" role="separator"></li>`
          : nothing
      }${repeat(
        others,
        ({ id }) => id,
        (conversation) => this.rowTemplate(tab, conversation),
      )}</ul>
      ${rows.length ? nothing : emptyList(tab, list.state)}
    </div>`;
  }

  private rowTemplate(
    tab: SwitcherTab,
    { id, title, place, recovery, thread }: SwitcherConversation,
  ) {
    const label = rowLabel(tab, title, place);
    const indicatorsId = `switcher-state-${encodeURIComponent(id)}`;
    return html`<li
      ${drawn(this.items.of(id))}
      class="switcher-item"
      data-conversation-id=${id}
      data-conversation-recovery=${recovery}
    >
      <button
        ${this.hints.button({
          id: encodeURIComponent(id),
          label,
          action: ACTION_HINT_ACTION.CONVERSATION_SWITCH,
          when: tab === this.tab,
          owner: () => this.items.get(id),
          clipRoots: () => [this.scrollports.get(tab)],
        })}
        type="button"
        class="switcher-row"
        data-conversation-status=${taskStatusKey(thread)}
        title=${title}
        aria-label=${label}
        aria-describedby=${indicatorsId}
        @click=${() => this.select({ tab, id, recovery })}
      >
        <bdi class="switcher-row-title">${title}</bdi>
        <span class="switcher-row-place" dir="auto" title=${place}>${place}</span>
        <span id=${indicatorsId} class="switcher-row-indicators"
          >${rowMeta(thread, id === this.openId)}</span
        >
      </button>
    </li>`;
  }

  // A tab says of its list what a folded group's header says of its rows.
  private tabMark(tab: SwitcherTab) {
    const conversations = conversationsOf(this.lists[tab]);
    const pressing = mostPressing(conversations.map(({ thread }) => thread));
    const unseen = conversations.find(
      ({ id, thread }) => thread.unseen && id !== this.openId,
    );
    if (pressing) {
      return html`<caffold-conversation-status-chip
        slot=${tab}
        .task=${pressing}
        staggered
      ></caffold-conversation-status-chip>`;
    }
    return unseen
      ? html`<span slot=${tab} class="switcher-tab-unseen"
          >${unseenCompleteMark(unseen.thread.taskId, "switcher-tab-mark")}</span
        >`
      : nothing;
  }

  private chooseTab(event: CustomEvent<SegmentedControlIntentDetail>) {
    event.stopPropagation();
    // The list that leaves cannot keep the focus the dialog opened with.
    const listFocused = this.scrollports
      .get(this.tab)
      ?.contains(this.shadowRoot?.activeElement ?? null);
    this.tab = event.detail.value as SwitcherTab;
    this.draw();
    if (listFocused) {
      this.scrollports.get(this.tab)?.focus({ preventScroll: true });
    }
  }

  private select(detail: ConversationSwitcherSelectDetail) {
    this.close();
    this.dispatchEvent(
      new CustomEvent<ConversationSwitcherSelectDetail>(
        CONVERSATION_SWITCHER_SELECT_EVENT,
        { bubbles: true, composed: true, detail },
      ),
    );
  }

  private get dialog() {
    return this.modal.value ?? null;
  }
}

function takeList(
  { state, conversations }: SwitcherList = {
    state: "loading",
    conversations: [],
  },
): HeldList {
  const sorted = conversations.toSorted(finishingOrder);
  const pinned = sorted.filter((conversation) => conversation.pinned);
  const others = sorted.filter((conversation) => !conversation.pinned);
  return {
    state,
    order: [...pinned, ...others].map(({ id }) => id),
    pinnedAtOpen: new Set(pinned.map(({ id }) => id)),
    conversations: byId(conversations),
  };
}

function refreshList(held: HeldList, list: SwitcherList): HeldList {
  if (held.state !== "loaded" && list.state === "loaded") {
    return takeList(list);
  }
  const conversations = byId(list.conversations);
  return {
    ...held,
    state: list.state,
    order: held.order.filter((id) => conversations.has(id)),
    conversations,
  };
}

function byId(conversations: SwitcherConversation[]) {
  return new Map(
    conversations.map((conversation) => [conversation.id, conversation]),
  );
}

function conversationsOf({ order, conversations }: HeldList) {
  return order.flatMap((id) => conversations.get(id) ?? []);
}

/**
 * Conversations that have not finished a turn first, then the most recently
 * finished.
 *
 * A conversation on its first turn has no finish to be placed by. Placed by
 * when it started, it would fall behind every one that finishes while it works.
 */
function finishingOrder(
  { thread: left }: SwitcherConversation,
  { thread: right }: SwitcherConversation,
) {
  const leftFinished = left.lastCompletedMs !== null;
  const rightFinished = right.lastCompletedMs !== null;
  if (leftFinished !== rightFinished) {
    return leftFinished ? 1 : -1;
  }
  return completedMs(right) - completedMs(left);
}

/**
 * When a conversation last finished a turn, or when it last moved if it has not
 * finished one.
 *
 * A list is ordered by this value within its finished and its unfinished
 * conversations, and a row with nothing else to report shows it, so the column
 * reads in order within each. A finished Task is not placed by its recency: a
 * Claude session sets its moved time to the moment it opens, so merely looking
 * at a Task would carry it to the top saying `now`.
 */
function completedMs(thread: SwitcherConversation["thread"]) {
  return thread.lastCompletedMs ?? thread.recencyMs ?? thread.updatedMs;
}

/** The place is what tells two similarly named conversations apart. */
function rowLabel(tab: SwitcherTab, title: string, place: string) {
  const values = { title: directionalValue(title) };
  if (!place) {
    return message(tab === "bots" ? copy.openBot : copy.openTask, values);
  }
  return message(tab === "bots" ? copy.openBotIn : copy.openTaskIn, {
    ...values,
    place: directionalValue(place),
  });
}

function emptyList(tab: SwitcherTab, state: SwitcherList["state"]) {
  const bots = tab === "bots";
  if (state === "loading") {
    return html`<caffold-loading-text class="switcher-empty"
      >${message(bots ? copy.loadingBots : copy.loadingTasks)}</caffold-loading-text
    >`;
  }
  if (state === "failed") {
    return html`<p class="switcher-empty" role="alert">${message(
      bots ? copy.botsNotLoaded : copy.tasksNotLoaded,
    )}</p>`;
  }
  return html`<p class="switcher-empty">${message(
    bots ? copy.noBots : copy.noActiveTasks,
  )}</p>`;
}

/**
 * The one thing a row says about where its conversation stands.
 *
 * This is the navigators' own cell: what the conversation is doing now outranks
 * an unviewed completion, and one doing nothing says when it last finished. The
 * conversation open now is the one being viewed, so it has no unviewed
 * completion.
 */
function rowMeta(thread: SwitcherConversation["thread"], open: boolean) {
  if (taskStatusView(thread)) {
    return html`<caffold-conversation-status-chip
      class="switcher-row-meta switcher-row-status"
      .task=${thread}
      staggered
    ></caffold-conversation-status-chip>`;
  }
  if (thread.unseen && !open) {
    return html`<span
      class="switcher-row-meta switcher-row-unseen"
      title=${message(copy.completedNotViewed)}
      aria-label=${message(copy.completedNotViewed)}
    ></span>`;
  }
  const ms = completedMs(thread);
  const age = formatRelativeAgePresentation(ms);
  return html`<time
    class="switcher-row-meta switcher-row-time"
    dir="ltr"
    datetime=${new Date(ms).toISOString()}
    aria-label=${age.label}
  >${age.text}</time>`;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-conversation-switcher-dialog": CaffoldConversationSwitcherDialog;
  }

  interface HTMLElementEventMap {
    [CONVERSATION_SWITCHER_SELECT_EVENT]: CustomEvent<ConversationSwitcherSelectDetail>;
  }
}
