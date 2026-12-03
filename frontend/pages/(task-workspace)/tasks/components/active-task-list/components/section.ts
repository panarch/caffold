import { html, nothing, type TemplateResult } from "lit";
import { customElement } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { SectionDirectoryObservation } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import {
  type TaskOperationsPresentation,
  taskStoreOperationsPresentation,
} from "#app/pages/(task-workspace)/task-store-status.js";
import { scopedStyle } from "#app/scoped-style.js";
import { containsAcrossShadowRoots } from "#app/shadow-roots.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./section.locale.js";
import "#tasks/components/task-status-chip.js";
import { type TaskStatusView, taskStatusView } from "#tasks/runtime-state.js";
import { sectionLabel } from "#tasks/task-format.js";
import { type ListedTask, taskThreadId } from "#tasks/task-list-model.js";
import { moveListItemBefore } from "../move-list-item.js";
import {
  CaffoldActiveTaskRow,
  type TaskRowIntent,
} from "./section/components/row.js";
import { unseenCompleteMark } from "./section/unseen-complete.js";

import unseenComplete from "./section/component-styles/unseen-complete.css.js";
import styles from "./section.css.js";

export const ACTIVE_TASK_SECTION_INTENT_EVENT =
  "caffold:active-task-section-intent";

// The component in each row a Section made. A row keeps it when it moves to
// another Section.
const rowComponents = new WeakMap<HTMLLIElement, CaffoldActiveTaskRow>();

export type ReorderMode = "none" | "tasks" | "sections";

// A Section as the list shows it. The Tasks awaiting recovery are shown as one
// more Section, with a label of their own and nothing to reorder; so are the
// pinned Tasks, which reorder among themselves.
export interface ListedSection {
  id: string;
  name?: string;
  repository: boolean;
  directory?: SectionDirectoryObservation;
  recovery?: boolean;
  pinned?: boolean;
  tasks: ListedTask[];
}

// What a Section shows, as the list hands it over.
export interface SectionSnapshot {
  section: ListedSection | null;
  selectedSectionId: string;
  selectedThreadId: string;
  taskOperations: TaskOperationsPresentation;
  reorderMode: ReorderMode;
  // The Tasks slide back in as Section reordering ends.
  revealTasks: boolean;
  // A move is being saved.
  pending: boolean;
}

// What the person asks of a Section through its header. Folding stays with the
// Section.
type SectionAction =
  | { type: "select-section" }
  | { type: "move"; direction: "up" | "down" }
  | { type: "drag-start" | "drag-move" | "drag-end"; clientY: number }
  | { type: "drag-cancel" };

export type SectionIntent =
  | ({ subject: "task" } & TaskRowIntent)
  | ({ subject: "section"; sectionId: string } & SectionAction);

const POINTER_DRAG_THRESHOLD_PX = 5;

// The ids of the groups folded in this browser, as a JSON array.
const FOLDED_GROUPS_KEY = "caffold:task-list-folded-groups";

// A folded header names the most pressing of these among its hidden Tasks.
const PRESSING_STATUSES: TaskStatusView["status"][] = [
  "waiting_for_approval",
  "waiting_on_user_input",
  "failed",
  "running",
  "background",
];

interface PointerGesture {
  pointerId: number;
  handle: HTMLButtonElement;
  startX: number;
  startY: number;
  dragging: boolean;
}

/**
 * One Section of the Active list: a header that folds and unfolds it, and a
 * list of its Task rows.
 *
 * The header is this element's template: the Section's name with a chevron,
 * then, in the columns the rows keep for their marks, what its folded Tasks
 * are doing and a New Task button that opens the Section. The pinned group
 * folds the same way; the Tasks awaiting recovery never fold. Which groups are
 * folded is this browser's choice, kept in `localStorage`, and a folded group
 * unfolds when the Task the list selects comes into it.
 *
 * The rows are kept outside the template: the Section creates, removes, and
 * moves them with `moveBefore()`, and takes in a row another Section hands
 * over, so a Task keeps its row element wherever it goes. Its own intents and
 * its rows' leave as `ACTIVE_TASK_SECTION_INTENT_EVENT`.
 */
@customElement("caffold-active-task-section")
export class CaffoldActiveTaskSection extends CaffoldElement {
  static override styles = [
    scopedStyle(unseenComplete, ".task-unseen-complete"),
    styles,
  ];

  private snapshot: SectionSnapshot = {
    section: null,
    selectedSectionId: "",
    selectedThreadId: "",
    taskOperations: taskStoreOperationsPresentation(null),
    reorderMode: "none",
    revealTasks: false,
    pending: false,
  };
  // The fold stored for this group, shown while it has rows to fold.
  private folded = false;
  private pointerGesture: PointerGesture | null = null;
  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints = new ActionHints(this);
  private readonly list = new DrawnRef<HTMLOListElement>(this);
  private readonly handle = new DrawnRef<HTMLButtonElement>(this);

  // A captured pointer's events reach the handle and rise to this element,
  // which follows the gesture from there.
  constructor() {
    super();
    this.addEventListener("pointermove", (event) =>
      this.handlePointerMove(event),
    );
    this.addEventListener("pointerup", (event) => this.handlePointerUp(event));
    this.addEventListener("pointercancel", (event) =>
      this.handlePointerCancel(event),
    );
    this.addEventListener("lostpointercapture", (event) =>
      this.handlePointerCancel(event),
    );
  }

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
    this.cancelPointerGesture({ announce: false });
  }

  // A move within the list stays connected.
  connectedMoveCallback() {}

  // `availableRows` are rows other Sections let go of, to be taken in by
  // thread. A caller that is still handing rows around leaves pruning to
  // `pruneRows()`.
  setSnapshot(
    snapshot: SectionSnapshot,
    {
      availableRows = new Map<string, HTMLLIElement>(),
      prune = true,
    }: { availableRows?: Map<string, HTMLLIElement>; prune?: boolean } = {},
  ) {
    const previous = this.snapshot;
    this.snapshot = snapshot;
    this.settleFold(previous);
    if (
      this.pointerGesture &&
      (snapshot.pending || snapshot.reorderMode !== "sections")
    ) {
      this.cancelPointerGesture({ announce: false });
    }
    this.requestUpdate();
    this.performUpdate();
    this.reconcileRows(availableRows);
    if (prune) {
      this.pruneRows();
    }
  }

  focusHandle() {
    this.handle.value?.focus();
  }

  containsReorderFocus(element: Element | null) {
    if (!element || !containsAcrossShadowRoots(this, element)) {
      return false;
    }
    return (
      Boolean(this.handle.value?.contains(element)) ||
      this.rowComponents().some((row) => row.containsReorderFocus(element))
    );
  }

  setDropPosition(position: "before" | "after" | "" = "") {
    this.toggleAttribute("data-section-drop-before", position === "before");
    this.toggleAttribute("data-section-drop-after", position === "after");
  }

  rowFor(threadId: string) {
    if (!threadId) {
      return null;
    }
    return this.rows().find((row) => row.dataset.threadId === threadId) ?? null;
  }

  actionHintScope(pull: ActionHintPull = {}) {
    const own = this.hints.scope(pull);
    const rowsHidden =
      this.snapshot.reorderMode === "sections" || this.showsFolded();
    return mergeActionHintScopes(
      own,
      ...(rowsHidden
        ? []
        : this.rowComponents().map((row) => row.actionHintScope(pull))),
    );
  }

  hasTaskRow(threadId: string) {
    return Boolean(this.rowFor(threadId));
  }

  containsTaskHandleFocus(threadId: string, element: Element | null) {
    return Boolean(
      this.rowComponentFor(threadId)?.containsReorderFocus(element),
    );
  }

  focusTaskHandle(threadId: string) {
    this.rowComponentFor(threadId)?.focusHandle();
  }

  // Marks where a dragged row would land and answers the Task it would go
  // before: `null` for the end, `undefined` when the row is not in this list.
  updateTaskDropTarget(threadId: string, clientY: number) {
    const list = this.list.value;
    const source = this.rowFor(threadId);
    if (!Number.isFinite(clientY) || !list || source?.parentElement !== list) {
      return undefined;
    }
    const candidates = this.rows().filter((row) => row !== source);
    const before =
      candidates.find((row) => {
        const bounds = row.getBoundingClientRect();
        return clientY < bounds.top + bounds.height / 2;
      }) ?? null;
    this.clearTaskDropTarget();
    const target = before ?? candidates.at(-1) ?? source;
    this.rowComponentFor(target.dataset.threadId ?? "")?.setDropPosition(
      before ? "before" : "after",
    );
    return before?.dataset.threadId ?? null;
  }

  clearTaskDropTarget() {
    for (const row of this.rowComponents()) {
      row.setDropPosition();
    }
  }

  // A Task changed without moving: only its row draws again, and the header
  // when it speaks for the folded rows.
  updateTask(task: ListedTask) {
    const threadId = taskThreadId(task);
    const row = this.rowFor(threadId);
    const section = this.snapshot.section;
    if (!threadId || !row || !section) {
      return false;
    }
    this.snapshot = {
      ...this.snapshot,
      section: {
        ...section,
        tasks: section.tasks.map((candidate) =>
          taskThreadId(candidate) === threadId ? task : candidate,
        ),
      },
    };
    this.syncRow(row, task);
    if (this.showsFolded()) {
      this.requestUpdate();
      this.performUpdate();
    }
    return true;
  }

  // Lets go of the rows of Tasks that moved to another Section, and removes
  // the rows of Tasks that left the list.
  transferableRows(localThreadIds: Set<string>, listedThreadIds: Set<string>) {
    const rows = new Map<string, HTMLLIElement>();
    for (const row of this.rows()) {
      const threadId = row.dataset.threadId ?? "";
      if (localThreadIds.has(threadId)) {
        continue;
      }
      if (listedThreadIds.has(threadId)) {
        rows.set(threadId, row);
      } else {
        row.remove();
      }
    }
    return rows;
  }

  moveTaskRow(threadId: string, beforeThreadId: string | null) {
    const list = this.list.value;
    const row = this.rowFor(threadId);
    const before = beforeThreadId ? this.rowFor(beforeThreadId) : null;
    if (
      !list ||
      row?.parentElement !== list ||
      (beforeThreadId && before?.parentElement !== list) ||
      row.nextElementSibling === before ||
      (!before && row === list.lastElementChild)
    ) {
      return;
    }
    moveListItemBefore(list, row, before);
  }

  pruneRows() {
    const listed = new Set(
      (this.snapshot.section?.tasks ?? []).map(taskThreadId),
    );
    for (const row of this.rows()) {
      if (!listed.has(row.dataset.threadId ?? "")) {
        row.remove();
      }
    }
  }

  // The header names the Section and holds its controls; the rows' list stays
  // empty here and is the Section's to fill.
  override render() {
    const { section } = this.snapshot;
    const header = section ? this.header(section) : nothing;
    return html`<div class="task-repository-header">${header}</div>
      <ol
        ${drawn(this.list)}
        class="task-list"
        @caffold:active-task-row-intent=${this.forwardTaskIntent}
      ></ol>`;
  }

  override updated() {
    const { section, reorderMode, revealTasks } = this.snapshot;
    if (this.dataset.reorderMode !== reorderMode) {
      this.dataset.reorderMode = reorderMode;
    }
    this.toggleAttribute("data-task-reveal", revealTasks);
    this.toggleAttribute("data-folded", this.showsFolded());
    this.toggleAttribute(
      "data-header-only",
      Boolean(section && !section.recovery && !section.tasks.length) ||
        this.showsFolded(),
    );
    const sectionId =
      section && !section.recovery && !section.pinned ? section.id : undefined;
    if (this.dataset.sectionId !== sectionId) {
      if (sectionId === undefined) {
        delete this.dataset.sectionId;
      } else {
        this.dataset.sectionId = sectionId;
      }
    }
  }

  // A group with rows to fold folds from its header; a group without, the
  // Tasks awaiting recovery, and every group while Sections reorder show the
  // same name without a button. A Section opens from its New Task button,
  // which shows the Section that is open. Reordering takes the header's marks
  // away, as it takes a row's, and Section reordering puts the handle in
  // their place.
  private header(section: ListedSection) {
    const { reorderMode, selectedSectionId, pending } = this.snapshot;
    const label = listedSectionLabel(section);
    const title = section.pinned
      ? message(copy.pinnedTasks)
      : section.recovery
        ? message(copy.tasksAwaitingSectionRecovery)
        : section.name;
    const group = section.recovery || section.pinned;
    const sorting = reorderMode === "sections";
    const foldable = this.canFold() && !sorting;
    const folded = this.showsFolded();
    const [icon, iconLabel] = section.recovery
      ? ["CircleAlert", message(copy.sectionRecovery)]
      : section.pinned
        ? ["Pin", message(copy.pinned)]
        : section.repository
          ? ["FolderGit2", message(copy.gitRepository)]
          : ["Folder", message(copy.directory)];
    const labelContent =
      section.directory?.status === "missing"
        ? html`
            <span class="task-repository-name">${label}</span>
            <span class="section-folder-warning" title=${message(copy.folderNotFound)}>
              ${inlineIcon("CircleAlert", message(copy.folderNotFound))}
            </span>
          `
        : label;
    const chevron = foldable
      ? inlineIcon(
          folded ? "ChevronRight" : "ChevronDown",
          "",
          "task-repository-chevron",
        )
      : nothing;
    const name = html`${inlineIcon(
      icon,
      iconLabel,
      section.pinned
        ? "task-repository-icon task-repository-pin-icon"
        : "task-repository-icon",
    )}<span class="task-repository-title"
      ><span class="task-repository-label">${labelContent}</span>${chevron}</span
    >`;
    let select: TemplateResult;
    if (foldable) {
      select = html`<button
        ${this.hints.disclosure({
          id: `section:${section.id}:fold`,
          label: `${folded ? message(copy.expand) : message(copy.collapse)} ${label}`,
          action: ACTION_HINT_ACTION.DISCLOSURE_TOGGLE,
        })}
        type="button"
        class="task-repository-select"
        title=${title}
        data-section-id=${group ? nothing : section.id}
        aria-expanded=${folded ? "false" : "true"}
        data-active-task-section-action="toggle-section"
        ?disabled=${pending}
        @click=${this.toggleFold}
      >${name}</button>`;
    } else {
      select = html`<div
        class="task-repository-select"
        title=${title}
        data-section-id=${group ? nothing : section.id}
      >${name}</div>`;
    }
    const open = group
      ? nothing
      : html`<button
          ${this.hints.button({
            id: `section:${section.id}`,
            label: message(copy.newTaskInLabel, { label }),
            action: ACTION_HINT_ACTION.SECTION_OPEN,
          })}
          type="button"
          class="section-open"
          data-section-id=${section.id}
          data-active-task-section-action="open-section"
          aria-current=${selectedSectionId === section.id ? "page" : "false"}
          aria-label=${message(copy.newTaskInLabel, { label })}
          title=${message(copy.newTaskInLabel, { label })}
          @click=${this.openSection}
        >${inlineIcon("Plus", "", "section-open-icon")}</button>`;
    const marks =
      reorderMode === "none"
        ? html`<span class="task-repository-end"
            >${folded ? this.foldedMark(section) : nothing}${open}</span
          >`
        : nothing;
    const handle = group
      ? nothing
      : html`<button
          ${drawn(this.handle)}
          ${this.hints.reorderHandle({
            id: `section:${section.id}:reorder`,
            label: message(copy.reorderLabel, { label }),
            action: ACTION_HINT_ACTION.REORDER_HANDLE_FOCUS,
            when: reorderMode === "sections",
          })}
          type="button"
          class="section-reorder-handle"
          data-section-id=${section.id}
          aria-label=${message(copy.reorderLabel, { label })}
          title=${message(copy.reorderLabel, { label })}
          ?disabled=${pending}
          @keydown=${this.handleHandleKeydown}
          @pointerdown=${this.handlePointerDown}
        >${inlineIcon(
          "Grip",
          message(copy.reorderSection),
          "section-reorder-handle-icon",
        )}</button>`;
    return html`${select}${marks}${handle}`;
  }

  // What a folded header says for the rows it hides, in a row's own order:
  // the first Task that finished unseen, or else the most pressing state.
  private foldedMark(section: ListedSection) {
    const { selectedThreadId } = this.snapshot;
    const unseen = section.tasks.find(
      (task) => task.unseen && taskThreadId(task) !== selectedThreadId,
    );
    if (unseen) {
      return unseenCompleteMark(taskThreadId(unseen), "task-repository-mark");
    }
    const pressing = mostPressing(section.tasks);
    return pressing
      ? html`<caffold-task-status-chip
          class="task-repository-mark"
          .task=${pressing}
          staggered
        ></caffold-task-status-chip>`
      : nothing;
  }

  // The fold this browser stored for a group is taken when the group first
  // arrives, and a folded group unfolds when the selected Task comes into it.
  // Folding the group of the selected Task keeps it folded.
  private settleFold(previous: SectionSnapshot) {
    const { section, selectedThreadId } = this.snapshot;
    const id = section?.id ?? "";
    if (id !== (previous.section?.id ?? "")) {
      this.folded = foldedGroups().has(id);
    }
    const arrived =
      holdsTask(section, selectedThreadId) &&
      !(
        selectedThreadId === previous.selectedThreadId &&
        holdsTask(previous.section, selectedThreadId)
      );
    if (arrived && this.folded) {
      this.setFold(false);
    }
  }

  private toggleFold(event: Event) {
    event.stopPropagation();
    this.setFold(!this.folded);
    this.requestUpdate();
  }

  private setFold(folded: boolean) {
    this.folded = folded;
    storeFold(this.snapshot.section?.id ?? "", folded);
  }

  // Only rows fold: the Tasks awaiting recovery always show theirs.
  private canFold() {
    const section = this.snapshot.section;
    return Boolean(section && !section.recovery && section.tasks.length);
  }

  private showsFolded() {
    return this.folded && this.canFold();
  }

  // The rows in the Section's order: kept where they are, taken in from
  // another Section, or new.
  private reconcileRows(availableRows: Map<string, HTMLLIElement>) {
    const section = this.snapshot.section;
    const list = this.list.value;
    if (!section || !list) {
      return;
    }
    const listed = new Set(section.tasks.map(taskThreadId));
    const nextListedRow = (start: Element | null) => {
      let row = start;
      while (row && !listed.has(row.getAttribute("data-thread-id") ?? "")) {
        row = row.nextElementSibling;
      }
      return row;
    };
    let nextRow = nextListedRow(list.firstElementChild);
    for (const task of section.tasks) {
      const threadId = taskThreadId(task);
      const row =
        this.rowFor(threadId) ??
        availableRows.get(threadId) ??
        document.createElement("li");
      availableRows.delete(threadId);
      row.dataset.threadId = threadId;
      row.dataset.taskListKey = section.id;
      this.syncRow(row, task);
      if (row === nextRow) {
        nextRow = nextListedRow(nextRow.nextElementSibling);
      } else {
        moveListItemBefore(list, row, nextRow);
      }
    }
  }

  private syncRow(row: HTMLLIElement, task: ListedTask) {
    let component = rowComponents.get(row);
    if (!component) {
      component = new CaffoldActiveTaskRow();
      rowComponents.set(row, component);
      row.replaceChildren(component);
    }
    const { section, selectedThreadId, taskOperations, reorderMode, pending } =
      this.snapshot;
    component.setSnapshot({
      task,
      selectedThreadId,
      taskOperations,
      reorderMode: reorderMode === "tasks",
      reorderable: !section?.recovery,
      pending,
    });
  }

  private openSection(event: Event) {
    event.stopPropagation();
    const sectionId = this.snapshot.section?.id;
    if (sectionId) {
      this.emitIntent({ type: "select-section" });
    }
  }

  private forwardTaskIntent(event: CustomEvent<TaskRowIntent>) {
    const target = event.target;
    if (
      !(target instanceof Element) ||
      target !== this.rowComponentFor(event.detail.threadId)
    ) {
      return;
    }
    event.stopPropagation();
    this.dispatchEvent(
      new CustomEvent<SectionIntent>(ACTIVE_TASK_SECTION_INTENT_EVENT, {
        bubbles: true,
        composed: true,
        detail: { subject: "task", ...event.detail },
      }),
    );
  }

  private handleHandleKeydown(event: KeyboardEvent) {
    const direction =
      event.key === "ArrowUp"
        ? "up"
        : event.key === "ArrowDown"
          ? "down"
          : null;
    if (!direction || this.handle.value?.disabled) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.emitIntent({ type: "move", direction });
  }

  private handlePointerDown(event: PointerEvent) {
    const handle = this.handle.value;
    if (
      !handle ||
      handle.disabled ||
      event.button !== 0 ||
      event.isPrimary === false
    ) {
      return;
    }
    handle.focus({ preventScroll: true });
    this.pointerGesture = {
      pointerId: event.pointerId,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
    };
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      this.pointerGesture = null;
    }
  }

  private handlePointerMove(event: PointerEvent) {
    const gesture = this.pointerGesture;
    if (gesture?.pointerId !== event.pointerId) {
      return;
    }
    if (!gesture.dragging) {
      const distance = Math.hypot(
        event.clientX - gesture.startX,
        event.clientY - gesture.startY,
      );
      if (distance < POINTER_DRAG_THRESHOLD_PX) {
        return;
      }
      gesture.dragging = true;
      this.toggleAttribute("data-dragging", true);
      this.emitIntent({ type: "drag-start", clientY: event.clientY });
    }
    event.preventDefault();
    this.emitIntent({ type: "drag-move", clientY: event.clientY });
  }

  private handlePointerUp(event: PointerEvent) {
    const gesture = this.pointerGesture;
    if (gesture?.pointerId !== event.pointerId) {
      return;
    }
    const dragging = gesture.dragging;
    this.finishPointerGesture();
    if (dragging) {
      event.preventDefault();
      this.emitIntent({ type: "drag-end", clientY: event.clientY });
    }
  }

  private handlePointerCancel(event: PointerEvent) {
    if (this.pointerGesture?.pointerId === event.pointerId) {
      this.cancelPointerGesture();
    }
  }

  cancelPointerGesture({ announce = true } = {}) {
    const dragging = Boolean(this.pointerGesture?.dragging);
    this.finishPointerGesture();
    if (dragging && announce) {
      this.emitIntent({ type: "drag-cancel" });
    }
  }

  private finishPointerGesture() {
    const gesture = this.pointerGesture;
    this.pointerGesture = null;
    this.removeAttribute("data-dragging");
    if (!gesture) {
      return;
    }
    try {
      if (gesture.handle.hasPointerCapture(gesture.pointerId)) {
        gesture.handle.releasePointerCapture(gesture.pointerId);
      }
    } catch {
      // The browser may already have released the capture.
    }
  }

  private emitIntent(action: SectionAction) {
    this.dispatchEvent(
      new CustomEvent<SectionIntent>(ACTIVE_TASK_SECTION_INTENT_EVENT, {
        bubbles: true,
        composed: true,
        detail: {
          subject: "section",
          sectionId: this.snapshot.section?.id ?? "",
          ...action,
        },
      }),
    );
  }

  // The rows this Section holds, in their order.
  private rows() {
    return [...(this.list.value?.children ?? [])] as HTMLLIElement[];
  }

  private rowComponents() {
    return this.rows().flatMap((row) => {
      const component = rowComponents.get(row);
      return component ? [component] : [];
    });
  }

  private rowComponentFor(threadId: string) {
    const row = this.rowFor(threadId);
    return (row && rowComponents.get(row)) ?? null;
  }
}

export function listedSectionLabel(section: ListedSection) {
  if (section.pinned) return message(copy.pinned);
  if (section.recovery) return message(copy.recovery);
  return sectionLabel(section.name);
}

function holdsTask(section: ListedSection | null, threadId: string) {
  return Boolean(
    threadId && section?.tasks.some((task) => taskThreadId(task) === threadId),
  );
}

function mostPressing(tasks: ListedTask[]) {
  let pressing: ListedTask | null = null;
  let rank = PRESSING_STATUSES.length;
  for (const task of tasks) {
    const status = taskStatusView(task)?.status;
    const taskRank = status ? PRESSING_STATUSES.indexOf(status) : -1;
    if (taskRank >= 0 && taskRank < rank) {
      pressing = task;
      rank = taskRank;
    }
  }
  return pressing;
}

// The groups folded in this browser. What cannot be read folds nothing.
function foldedGroups() {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(FOLDED_GROUPS_KEY) ?? "[]",
    );
    return new Set(
      Array.isArray(stored)
        ? stored.filter((id): id is string => typeof id === "string")
        : [],
    );
  } catch {
    return new Set<string>();
  }
}

// Read again before each write, as every group writes the same list. A group
// that leaves the list keeps its entry, so it comes back as it was.
function storeFold(groupId: string, folded: boolean) {
  const groups = foldedGroups();
  if (!groupId || groups.has(groupId) === folded) {
    return;
  }
  if (folded) {
    groups.add(groupId);
  } else {
    groups.delete(groupId);
  }
  try {
    window.localStorage.setItem(FOLDED_GROUPS_KEY, JSON.stringify([...groups]));
  } catch {
    // localStorage can be unavailable in private or restricted contexts.
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-active-task-section": CaffoldActiveTaskSection;
  }

  interface HTMLElementEventMap {
    [ACTIVE_TASK_SECTION_INTENT_EVENT]: CustomEvent<SectionIntent>;
  }
}
