import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type {
  ActiveTask,
  ActiveTaskTopPlacement,
  ArchivedTask,
} from "#app/api.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import { copy } from "./navigator.locale.js";
import "#app/keyboard-navigation/components/presentation.js";
import { ScrollSurfaces, scrollBackToTop } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "../../components/conversation-switcher-button.js";
import type { CaffoldConversationSwitcherButton } from "../../components/conversation-switcher-button.js";
import type { SwitcherList } from "../../components/conversation-switcher-dialog.js";
import "../../components/server-mark.js";
import type { WorkspaceLiveUpdates } from "../../live-updates.js";
import type { TaskTransportState } from "../../runtime-state.js";
import { taskIdOf } from "../../task-identity.js";
import {
  type TaskStoreStatusSnapshot,
  taskStoreOperationsPresentation,
} from "../../task-store-status.js";
import type { ListedTask } from "../task-list-model.js";
import "./active-task-list.js";
import type {
  ActiveTaskListState,
  ArchiveSyncDetail,
  CaffoldActiveTaskList,
  ReorderMode,
  SectionSummary,
} from "./active-task-list.js";
import "./archived-task-list.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import { focusedElement } from "#app/shadow-roots.js";
import type { TaskNavigatorIntent } from "../task-navigator-intent-event.js";
import { TASK_NAVIGATOR_INTENT_EVENT } from "../task-navigator-intent-event.js";
import type { TaskNavigatorTransportChangeDetail } from "./active-task-list.js";
import type {
  ArchivedTaskListState,
  ArchivedTaskRestoredDetail,
  CaffoldArchivedTaskList,
} from "./archived-task-list.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./navigator.css.js";

const ICON = "task-action-icon";
const ITEM_ICON = "task-action-icon task-list-actions-item-icon";

let taskNavigatorInstanceId = 0;

// Both lists together, as `caffold:task-navigator-list-state` says them.
export interface TaskNavigatorListState {
  count: number;
  activeEmpty: boolean;
  activeError: string;
  archivedCount: number;
  loaded: boolean;
  loading: boolean;
  error: string;
  selectedSection: SectionSummary | null;
  selectedRecovery: ActiveTaskListState["selectedRecovery"];
}

/**
 * The Tasks tab's navigation pane: the workspace header with Switch
 * conversation and the Task list actions menu (New Task, Reorder Tasks,
 * Reorder Sections), and below it the Active list and the Archived list. While
 * the list reorders, the menu's button finishes reordering instead.
 *
 * The workspace and the Tasks layout reach both lists through it. It reveals
 * the Archived list once both have first answered, and hands the Archived list
 * what the Active list learns: the transport, and Tasks archived or restored.
 */
@customElement("caffold-task-navigator")
export class CaffoldTaskNavigator extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".task-list-header-action"),
    scopedStyle(actionIcon, ".task-action-icon"),
    styles,
  ];

  private active = false;
  private reorderMode: ReorderMode = "none";
  private taskOperations = taskStoreOperationsPresentation(null);
  private lastPublishedListState = "";

  private readonly actionsPopoverId =
    `task-list-actions-${++taskNavigatorInstanceId}`;
  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly listScroll = new DrawnRef<HTMLDivElement>(this);
  private readonly activeList = new DrawnRef<CaffoldActiveTaskList>(this);
  private readonly archivedList = new DrawnRef<CaffoldArchivedTaskList>(this);
  private readonly switcher = new DrawnRef<CaffoldConversationSwitcherButton>(
    this,
  );
  private readonly actionsToggle = new DrawnRef<HTMLButtonElement>(this);
  private readonly actionsMenu = new DrawnRef<HTMLDivElement>(this);

  constructor() {
    super();
    this.addEventListener("keydown", (event) =>
      this.exitReorderOnEscape(event),
    );
  }

  override connectedCallback() {
    super.connectedCallback();
    this.draw();
    if (this.active) {
      void this.activate({ force: true });
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.closeActionsPopover();
  }

  get streamState(): TaskTransportState {
    return this.activeTaskList.streamState;
  }

  async activate({ force = false } = {}) {
    this.active = true;
    const activeList = this.activeTaskList;
    // Task list events need the Active rows loaded, not the Archived ones.
    const tasksRequest = activeList.activate({ force }).then((tasks) => {
      if (
        this.active &&
        this.isConnected &&
        document.visibilityState === "visible"
      ) {
        activeList.connectStream();
      }
      return tasks;
    });
    const archivedRequest = this.taskOperations.blocked
      ? Promise.resolve(null)
      : this.archivedTaskList.activate({ force });
    const [tasks, archived] = await Promise.all([
      tasksRequest,
      archivedRequest,
    ]);
    return { tasks, archived };
  }

  setLiveUpdates(liveUpdates: WorkspaceLiveUpdates | null) {
    this.activeTaskList.setLiveUpdates(liveUpdates);
  }

  // The store's own gate is the only one the whole navigator shares. Codex
  // being unready locks nothing here: rows open for reading, and a new Task
  // can always be started with the other agent.
  setTaskStoreStatusSnapshot(snapshot: TaskStoreStatusSnapshot | null) {
    const presentation = taskStoreOperationsPresentation(snapshot);
    if (this.taskOperations.key === presentation.key) {
      return;
    }
    this.taskOperations = presentation;
    this.activeTaskList.setTaskOperations(presentation);
    this.archivedTaskList.setTaskOperations(presentation);
    this.draw();
  }

  setSelectedSubject(subject: { kind: "task" | "section"; id: string } | null) {
    this.activeTaskList.setSelectedSubject(subject);
  }

  upsertCanonicalTask(task: ListedTask) {
    this.activeTaskList.upsertCanonicalTask(task);
  }

  placeCanonicalTaskAtTop(task: ListedTask, placement: ActiveTaskTopPlacement) {
    this.activeTaskList.placeCanonicalTaskAtTop(task, placement);
  }

  acceptArchivedTask(task: ArchivedTask) {
    const taskId = taskIdOf(task);
    if (!taskId) {
      return;
    }
    this.activeTaskList.removeTask(taskId);
    this.archivedTaskList.acceptTask(task);
  }

  acceptRestoredTask(task: ActiveTask, placement: ActiveTaskTopPlacement) {
    const taskId = taskIdOf(task);
    if (!taskId) {
      return;
    }
    this.archivedTaskList.removeTask(taskId);
    this.activeTaskList.placeCanonicalTaskAtTop(task, placement);
  }

  restoreThread(taskId: string) {
    return this.archivedTaskList.restoreThread(taskId);
  }

  deleteThreads(taskIds: readonly string[]) {
    return this.archivedTaskList.deleteThreads(taskIds);
  }

  removeTask(taskId: string) {
    this.activeTaskList.removeTask(taskId);
  }

  taskFor(taskId: string) {
    return this.activeTaskList.taskFor(taskId);
  }

  // The active Tasks as the conversation switcher lists them.
  switcherList(): SwitcherList {
    const activeList = this.activeTaskList;
    const { loaded, error } = activeList.listState();
    let state: SwitcherList["state"] = error ? "failed" : "loading";
    if (loaded) {
      state = "loaded";
    }
    return {
      state,
      conversations: activeList
        .tasksWithSections()
        .map(({ task, sectionName, pinned }) => ({
          id: taskIdOf(task),
          title: task.title,
          place: sectionName,
          pinned,
          recovery: "recovery" in task,
          thread: task,
        })),
    };
  }

  sectionFor(sectionId: string) {
    return this.activeTaskList.sectionFor(sectionId);
  }

  sectionForDirectory(path: string) {
    return this.activeTaskList.sectionForDirectory(path);
  }

  sectionForTask(taskId: string) {
    return this.activeTaskList.sectionForTask(taskId);
  }

  isPinned(taskId: string) {
    return this.activeTaskList.isPinned(taskId);
  }

  // Reads the list again, past any load already in flight.
  async reloadTasks() {
    return await this.activeTaskList.loadTasks({
      force: true,
      requireFresh: true,
    });
  }

  recoveryFor(taskId: string) {
    return this.activeTaskList.recoveryFor(taskId);
  }

  isTransportAvailable() {
    return this.activeTaskList.isTransportAvailable();
  }

  suspendForeground() {
    this.activeTaskList.suspendStream();
  }

  recoverForeground() {
    return this.activeTaskList.recoverForeground();
  }

  setReorderMode(mode: ReorderMode, { restoreFocus = true } = {}) {
    if (this.reorderMode === mode) {
      return;
    }
    const activeList = this.activeTaskList;
    const handleHadFocus = activeList.containsReorderFocus(focusedElement());
    const previous = this.reorderMode;
    this.reorderMode = mode;
    activeList.setReorderMode(mode, {
      revealTasks: previous === "sections" && mode === "none" && restoreFocus,
    });
    this.draw();
    if (mode === "none" && restoreFocus && handleHadFocus) {
      queueMicrotask(() => this.actionsButton?.focus());
    }
  }

  exitReorderMode(options: { restoreFocus?: boolean } = {}) {
    this.closeActionsPopover();
    this.setReorderMode("none", options);
  }

  scrollToTop() {
    scrollBackToTop(this.scrollRoot);
  }

  listState(): TaskNavigatorListState {
    const active = this.activeTaskList.listState();
    const archived = this.archivedTaskList.listState();
    return {
      count: active.count + archived.count,
      activeEmpty: active.empty,
      activeError: active.error,
      archivedCount: archived.count,
      loaded: active.loaded && archived.loaded,
      loading: active.loading || archived.loading,
      error: active.error || archived.error,
      selectedSection: active.selectedSection,
      selectedRecovery: active.selectedRecovery,
    };
  }

  // The header's actions and the lists'; while the list reorders, only the
  // toggle that finishes and the handles.
  actionHintScope() {
    const own = this.hints.scope({ clipRoots: [this] });
    const reordering = this.reorderMode !== "none";
    const clipRoots = [this, this.scrollRoot];
    return mergeActionHintScopes(
      own,
      reordering
        ? null
        : this.switcher.value?.actionHintScope({
            scopeId: "task-list",
            clipRoots: [this],
          }),
      this.activeTaskList.actionHintScope({ clipRoots }),
      reordering
        ? null
        : this.archivedTaskList.actionHintScope({
            scopeId: "task-list:archived",
            clipRoots,
          }),
    );
  }

  keyboardNavigationContexts() {
    return this.keyboard.contexts({
      actionHints: (pull) => this.hints.scope(pull),
    });
  }

  scrollSurfaceScope() {
    return {
      ...this.surfaces.scope({ label: message(copy.taskList) }),
      blocked: this.reorderMode !== "none",
    };
  }

  override render() {
    const blocked = this.taskOperations.blocked;
    const reordering = this.reorderMode !== "none";
    const finish = message(
      this.reorderMode === "sections"
        ? copy.finishReorderingSections
        : copy.finishReorderingTasks,
    );
    const actionsLabel = reordering ? finish : message(copy.taskListActions);
    const popoverId = this.actionsPopoverId;
    // While reordering, the button shows the arrows its pressed look moves.
    const actionsIcon = reordering
      ? inlineIcon("ArrowDownUp", finish, ICON)
      : inlineIcon("Menu", actionsLabel, ICON);

    return html`
      <header class="task-list-section-header task-list-primary-header">
        <caffold-server-mark></caffold-server-mark>
        <h2 class="task-list-title">${message(copy.tasks)}</h2>
        <span class="task-list-primary-actions">
          <caffold-conversation-switcher-button
            ${drawn(this.switcher)}
          ></caffold-conversation-switcher-button>
          <button
            ${drawn(this.actionsToggle)}
            ${this.hints.button({
              id: reordering
                ? `task-list:reorder:finish:${this.reorderMode}`
                : "task-list:actions:open",
              label: actionsLabel,
              action: reordering
                ? ACTION_HINT_ACTION.REORDER_FINISH
                : ACTION_HINT_ACTION.TASK_LIST_ACTIONS_OPEN,
            })}
            type="button"
            class="task-list-header-action task-list-actions"
            data-task-action="toggle-task-list-actions"
            aria-label=${actionsLabel}
            aria-pressed=${reordering}
            title=${actionsLabel}
            popovertarget=${popoverId}
            @click=${this.toggleActions}
          >${actionsIcon}</button>
          <div
            ${drawn(this.actionsMenu)}
            ${this.keyboard.popover({
              id: "task-list:actions",
              label: message(copy.taskListActions),
              sessionBound: true,
              when: !reordering,
            })}
            id=${popoverId}
            class="task-list-actions-popover"
            popover="auto"
            @beforetoggle=${returnPopoverFocus}
            role="group"
            aria-label=${message(copy.taskListActions)}
            @caffold:keyboard-session-dismiss=${this.closeActionsPopover}
          >
            <button
              ${this.hints.button({
                id: "new-task",
                label: message(copy.newTask),
                action: ACTION_HINT_ACTION.TASK_CREATE,
                badgeAt: "center-end",
              })}
              type="button"
              data-task-action="open-new"
              title=${blocked ? this.taskOperations.title : nothing}
              ?disabled=${blocked}
              popovertarget=${popoverId}
              popovertargetaction="hide"
              @click=${this.openNewTask}
            >${inlineIcon("Plus", "", ITEM_ICON)}<span>${message(copy.newTask)}</span></button>
            <hr class="task-list-actions-divider">
            <button
              ${this.hints.button({
                id: "tasks",
                label: message(copy.reorderTasks),
                action: ACTION_HINT_ACTION.REORDER_SELECT,
                badgeAt: "center-end",
              })}
              type="button"
              data-task-action="select-reorder-mode"
              data-reorder-mode="tasks"
              popovertarget=${popoverId}
              popovertargetaction="hide"
              @click=${() => this.setReorderMode("tasks")}
            >${inlineIcon("ListTodo", "", ITEM_ICON)}<span
              >${message(copy.reorderTasks)}</span
            ></button>
            <button
              ${this.hints.button({
                id: "sections",
                label: message(copy.reorderSections),
                action: ACTION_HINT_ACTION.REORDER_SELECT,
                badgeAt: "center-end",
              })}
              type="button"
              data-task-action="select-reorder-mode"
              data-reorder-mode="sections"
              popovertarget=${popoverId}
              popovertargetaction="hide"
              @click=${() => this.setReorderMode("sections")}
            >${inlineIcon("Folder", "", ITEM_ICON)}<span
              >${message(copy.reorderSections)}</span
            ></button>
            <caffold-keyboard-navigation-presentation
              ${this.keyboard.presentation()}
            ></caffold-keyboard-navigation-presentation>
          </div>
        </span>
      </header>
      <div
        ${drawn(this.listScroll)}
        ${this.surfaces.surface({
          id: "task-list",
          when: !reordering,
          clipRoots: () => [this, this.listScroll.value],
        })}
        class="task-list-scroll"
      >
        <caffold-active-task-list
          ${drawn(this.activeList)}
          @caffold:active-task-list-state=${this.activeListChanged}
          @caffold:active-task-list-initial-settled=${this.listSettled}
          @caffold:active-task-list-archive-sync=${this.syncArchived}
          @caffold:task-navigator-transport-change=${this.transportChanged}
          @caffold:active-task-list-focus-reorder-toggle=${this.focusActions}
          @caffold:active-task-list-new-task=${this.openNewTask}
        ></caffold-active-task-list>
        <caffold-archived-task-list
          ${drawn(this.archivedList)}
          hidden
          @caffold:archived-task-list-state=${this.archivedListChanged}
          @caffold:archived-task-list-initial-settled=${this.listSettled}
          @caffold:archived-task-restored=${this.taskRestored}
        ></caffold-archived-task-list>
      </div>
    `;
  }

  override updated() {
    if (this.dataset.reorderMode !== this.reorderMode) {
      this.dataset.reorderMode = this.reorderMode;
    }
  }

  private draw() {
    this.requestUpdate();
    this.performUpdate();
  }

  // While reordering, the button finishes it instead of opening the menu.
  private toggleActions(event: Event) {
    event.stopPropagation();
    if (this.reorderMode !== "none") {
      event.preventDefault();
      this.setReorderMode("none");
    }
  }

  private openNewTask(event: Event) {
    event.stopPropagation();
    if (this.taskOperations.blocked) {
      return;
    }
    this.exitReorderMode({ restoreFocus: false });
    this.dispatchIntent({ type: "new-task" });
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
    this.exitReorderMode();
  }

  private closeActionsPopover() {
    const popover = this.actionsPopover;
    if (!popover?.matches(":popover-open")) {
      return;
    }
    try {
      popover.hidePopover();
    } catch {
      // A parent transition may already have detached the retained shell.
    }
  }

  // The workspace hears the Active list's state at the navigator, so it goes
  // on from here.
  private activeListChanged() {
    this.publishListState();
  }

  private archivedListChanged(event: CustomEvent<ArchivedTaskListState>) {
    event.stopPropagation();
    this.publishListState();
  }

  // The Archived list is revealed once both lists have first answered.
  private listSettled(event: Event) {
    event.stopPropagation();
    this.archivedTaskList.setRevealed(
      this.activeTaskList.initialRequestSettled &&
        this.archivedTaskList.initialRequestSettled,
    );
    this.publishListState();
  }

  private syncArchived(event: CustomEvent<ArchiveSyncDetail>) {
    event.stopPropagation();
    const { action, taskId } = event.detail;
    if (action === "refresh") {
      void this.archivedTaskList.loadArchived({ force: true });
    } else {
      this.archivedTaskList.removeTask(taskId);
    }
  }

  private taskRestored(event: CustomEvent<ArchivedTaskRestoredDetail>) {
    event.stopPropagation();
    this.activeTaskList.acceptTask(
      event.detail.task,
      event.detail.activeTopPlacement,
    );
  }

  private transportChanged(
    event: CustomEvent<TaskNavigatorTransportChangeDetail>,
  ) {
    this.archivedTaskList.setTransportState(event.detail.state);
  }

  private focusActions(event: Event) {
    event.stopPropagation();
    this.actionsButton.focus();
  }

  private publishListState() {
    const detail = this.listState();
    const signature = JSON.stringify(detail);
    if (signature === this.lastPublishedListState) {
      return;
    }
    this.lastPublishedListState = signature;
    this.dispatchEvent(
      new CustomEvent<TaskNavigatorListState>(
        "caffold:task-navigator-list-state",
        { bubbles: true, composed: true, detail },
      ),
    );
  }

  private dispatchIntent(detail: TaskNavigatorIntent) {
    this.dispatchEvent(
      new CustomEvent<TaskNavigatorIntent>(TASK_NAVIGATOR_INTENT_EVENT, {
        bubbles: true,
        composed: true,
        detail,
      }),
    );
  }

  // The lists are drawn the first time one is needed, which can be before the
  // navigator is in the document.
  private get activeTaskList() {
    this.performUpdate();
    return this.activeList.value as CaffoldActiveTaskList;
  }

  private get archivedTaskList() {
    this.performUpdate();
    return this.archivedList.value as CaffoldArchivedTaskList;
  }

  private get scrollRoot() {
    this.performUpdate();
    return this.listScroll.value as HTMLDivElement;
  }

  private get actionsButton() {
    return this.actionsToggle.value as HTMLButtonElement;
  }

  private get actionsPopover() {
    return this.actionsMenu.value as HTMLDivElement;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-navigator": CaffoldTaskNavigator;
  }

  interface HTMLElementEventMap {
    "caffold:task-navigator-list-state": CustomEvent<TaskNavigatorListState>;
  }
}
