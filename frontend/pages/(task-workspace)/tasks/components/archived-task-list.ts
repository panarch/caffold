import { html, nothing, type TemplateResult } from "lit";
import { customElement } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import {
  type ActiveTask,
  type ActiveTaskTopPlacement,
  type ArchivedTask,
  deleteTask,
  getArchivedTasks,
  restoreTask,
} from "#app/api.js";
import {
  directionalValue,
  localizedError,
  message,
} from "#app/localization.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./archived-task-list.locale.js";
import "#components/loading-text.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import {
  type TaskOperationsPresentation,
  taskStoreOperationsPresentation,
} from "../../task-store-status.js";
import {
  isTaskTransportStale,
  TASK_TRANSPORT_STATE,
  type TaskTransportState,
} from "../runtime-state.js";
import { formatRelativeAgePresentation } from "../task-format.js";
import {
  groupTasksByRepository,
  mergeTaskListPage,
  sortTasksByRecency,
  type TaskRepositoryGroup,
  taskThreadId,
  taskWorktreeLabel,
  upsertTask,
} from "../task-list-model.js";
import type {
  ArchivedDeleteTarget,
  ArchivedTaskListIntent,
} from "../task-navigator-intent-event.js";
import { TASK_NAVIGATOR_INTENT_EVENT } from "../task-navigator-intent-event.js";

import secondaryButton from "#app/component-styles/secondary-button.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./archived-task-list.css.js";

export const ARCHIVED_TASK_LIST_INITIAL_SETTLED_EVENT =
  "caffold:archived-task-list-initial-settled";
export const ARCHIVED_TASK_RESTORED_EVENT = "caffold:archived-task-restored";
export const ARCHIVED_TASK_LIST_STATE_EVENT =
  "caffold:archived-task-list-state";

// What the list says about itself with `ARCHIVED_TASK_LIST_STATE_EVENT`.
export interface ArchivedTaskListState {
  count: number;
  loaded: boolean;
  loading: boolean;
  error: string;
}

// A restored Task and where it goes at the top of the Active list.
export interface ArchivedTaskRestoredDetail {
  task: ActiveTask;
  activeTopPlacement: ActiveTaskTopPlacement;
}

/**
 * The Archived list: archived Tasks by repository, most recently active
 * first, a page at a time, each with Restore and Delete.
 *
 * It stays hidden until its navigator reveals it, once both lists have first
 * answered, so the two do not arrive one after the other. It also stays hidden
 * while the server has answered that no Task is archived.
 */
@customElement("caffold-archived-task-list")
export class CaffoldArchivedTaskList extends CaffoldElement {
  static override styles = [
    scopedStyle(
      busySpin,
      ".task-archived-action-button.is-loading > .task-archived-action-icon",
    ),
    scopedStyle(secondaryButton, ".task-secondary-button"),
    styles,
  ];

  private archivedTasks: ArchivedTask[] = [];
  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this],
  });
  private loading = false;
  private loadingMore = false;
  private loaded = false;
  private error: Error | null = null;
  private loadMoreError: Error | null = null;
  private nextCursor: string | null = null;
  private requestId = 0;
  private readonly deletedDuringRead = new Set<string>();
  private loadPromise: Promise<{
    tasks: ArchivedTask[];
    nextCursor: string | null;
  } | null> | null = null;
  private settled = false;
  private revealed = false;
  private transportState: TaskTransportState = TASK_TRANSPORT_STATE.IDLE;
  private taskOperations = taskStoreOperationsPresentation(null);
  private readonly restoring = new Set<string>();
  private readonly restoreErrors = new Map<string, Error>();
  private readonly deletions = new Map<string, "queued" | "deleting">();
  private readonly deleteErrors = new Map<string, Error>();
  private readonly iconsReady = () => this.requestUpdate();

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
    this.draw();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
    this.requestId += 1;
    this.loadPromise = null;
    this.loading = false;
    this.loadingMore = false;
  }

  // Whether the first load has answered, one way or the other.
  get initialRequestSettled() {
    return this.settled;
  }

  async activate({ force = false } = {}) {
    if (this.taskOperations.blocked) {
      return null;
    }
    return await this.loadArchived({ force });
  }

  setTaskOperations(presentation: TaskOperationsPresentation) {
    if (this.taskOperations.key === presentation.key) {
      return;
    }
    if (!this.taskOperations.blocked && presentation.blocked) {
      this.requestId += 1;
      this.loadPromise = null;
      this.loading = false;
      this.loadingMore = false;
    }
    this.taskOperations = presentation;
    this.draw();
  }

  setRevealed(revealed: boolean) {
    if (this.revealed === revealed) {
      return;
    }
    this.revealed = revealed;
    this.draw();
  }

  setTransportState(state: TaskTransportState | null | undefined) {
    const previous = this.transportState;
    this.transportState = state ?? TASK_TRANSPORT_STATE.IDLE;
    if (
      isTaskTransportStale(previous) !==
      isTaskTransportStale(this.transportState)
    ) {
      this.draw();
    }
  }

  acceptTask(task: ArchivedTask) {
    if (!taskThreadId(task)) {
      return;
    }
    this.archivedTasks = upsertTask(this.archivedTasks, task);
    this.loaded = true;
    this.error = null;
    this.draw();
  }

  removeTask(threadId: string) {
    if (!threadId) {
      return;
    }
    const remaining = this.archivedTasks.filter(
      (candidate) => taskThreadId(candidate) !== threadId,
    );
    if (remaining.length === this.archivedTasks.length) {
      return;
    }
    this.archivedTasks = remaining;
    this.restoreErrors.delete(threadId);
    this.deleteErrors.delete(threadId);
    this.draw();
  }

  async restoreThread(threadId: string) {
    if (!threadId || !this.canChange(threadId)) {
      return null;
    }
    this.restoring.add(threadId);
    this.restoreErrors.delete(threadId);
    this.error = null;
    this.draw();
    try {
      const response = await restoreTask(threadId);
      const task = response?.task;
      if (!task) {
        throw localizedError(copy.restoredTaskResponseMissingCanonicalTask);
      }
      this.archivedTasks = this.archivedTasks.filter(
        (candidate) => taskThreadId(candidate) !== threadId,
      );
      this.draw();
      this.dispatchEvent(
        new CustomEvent<ArchivedTaskRestoredDetail>(
          ARCHIVED_TASK_RESTORED_EVENT,
          {
            bubbles: true,
            detail: { task, activeTopPlacement: response.activeTopPlacement },
          },
        ),
      );
      return task;
    } catch (error) {
      const failure = asError(error);
      this.error = failure;
      this.restoreErrors.set(threadId, failure);
      return null;
    } finally {
      this.restoring.delete(threadId);
      this.draw();
    }
  }

  async deleteThreads(threadIds: readonly string[]) {
    const pending = threadIds.filter((id) => this.canChange(id));
    for (const id of pending) {
      this.deletions.set(id, "queued");
    }
    for (const id of pending) {
      if (this.isConnected && this.mutationsAvailable) {
        await this.deleteThread(id);
      } else {
        this.deletions.delete(id);
      }
    }
    this.draw();
  }

  private async deleteThread(threadId: string) {
    this.deletions.set(threadId, "deleting");
    this.deleteErrors.delete(threadId);
    this.draw();
    try {
      await deleteTask(threadId);
      if (this.loading || this.loadingMore) {
        this.deletedDuringRead.add(threadId);
      }
      this.removeTask(threadId);
    } catch (error) {
      this.deleteErrors.set(threadId, asError(error));
    } finally {
      this.deletions.delete(threadId);
      this.draw();
    }
  }

  async loadArchived({ force = false } = {}) {
    if (this.taskOperations.blocked) {
      return null;
    }
    if (this.loaded && !force) {
      return { tasks: this.archivedTasks, nextCursor: this.nextCursor };
    }
    if (this.loadPromise) {
      return await this.loadPromise;
    }
    const request = this.performLoad();
    this.loadPromise = request;
    try {
      return await request;
    } finally {
      if (this.loadPromise === request) {
        this.loadPromise = null;
      }
    }
  }

  listState(): ArchivedTaskListState {
    return {
      count: this.archivedTasks.length,
      loaded: this.loaded,
      loading: !this.taskOperations.blocked && (this.loading || !this.settled),
      error: this.error?.message ?? "",
    };
  }

  actionHintScope({
    scopeId = "task-list:archived",
    ...pull
  }: ActionHintPull = {}) {
    return this.hints.scope({ ...pull, scopeId });
  }

  override render() {
    if (!this.shown) {
      return nothing;
    }
    const tasks = sortTasksByRecency(this.archivedTasks);
    const blocked = this.taskOperations.blocked;
    let content: TemplateResult | typeof nothing;
    if (blocked && !tasks.length) {
      content = html`<p class="task-section-message"
        >${this.taskOperations.message}</p
      >`;
    } else if (this.loading && !tasks.length) {
      content = html`<p class="task-section-message"
        ><caffold-loading-text>${message(copy.loading)}</caffold-loading-text></p
      >`;
    } else if (this.error && !tasks.length) {
      content = html`<div class="task-section-message" role="alert">
        <p>${this.error.message}</p>
        <button
          ${this.hints.button({
            id: "retry",
            label: message(copy.retry),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="task-secondary-button"
          data-task-action="retry-archived-task-list"
          ?disabled=${blocked}
          @click=${this.retry}
        >${message(copy.retry)}</button>
      </div>`;
    } else if (!tasks.length) {
      content = this.nextCursor
        ? nothing
        : html`<p class="task-section-message"
        >${message(copy.noArchivedCaffoldTasks)}</p
      >`;
    } else {
      content = html`<ol
        class="task-repository-groups"
        data-task-section="archived"
      >${repeat(
        groupTasksByRepository(tasks),
        (group) => group.key,
        (group) => this.groupTemplate(group),
      )}</ol>`;
    }
    return html`
      <header class="task-list-section-header">
        <h2>${message(copy.archived)}</h2>
      </header>
      ${content}
      ${this.paginationTemplate()}
    `;
  }

  // The host is a region only while shown; `hidden` says which it is now.
  override updated() {
    const shown = this.shown;
    if (this.hidden !== shown) {
      return;
    }
    this.hidden = !shown;
    this.classList.toggle("task-list-section", shown);
    if (shown) {
      this.dataset.taskSection = "archived";
      this.setAttribute("role", "region");
      this.setAttribute("aria-label", message(copy.archivedCaffoldTasks));
    } else {
      delete this.dataset.taskSection;
      this.removeAttribute("role");
      this.removeAttribute("aria-label");
    }
  }

  // A list that has not answered, or could not be read, is not known to be
  // empty, so it still shows its loading or its error.
  private get shown() {
    const knownEmpty =
      this.loaded && !this.archivedTasks.length && !this.nextCursor;
    return this.revealed && !knownEmpty;
  }

  private draw() {
    this.requestUpdate();
    this.performUpdate();
    this.dispatchEvent(
      new CustomEvent<ArchivedTaskListState>(ARCHIVED_TASK_LIST_STATE_EVENT, {
        bubbles: true,
        detail: this.listState(),
      }),
    );
  }

  private groupTemplate(group: TaskRepositoryGroup) {
    const [icon, label] = group.repository
      ? ["FolderGit2", message(copy.gitRepository)]
      : ["Folder", message(copy.directory)];
    const groupName = group.rootPath || group.label;
    const deleteLabel = message(copy.deleteLoadedArchivedTasksInGroupName, {
      groupName,
    });
    return html`<li
      class="task-repository-group"
      data-task-repository-key=${group.key}
    >
      <div class="task-repository-header" title=${group.rootPath}>
        ${inlineIcon(icon, label, "task-repository-icon")}
        <span class="task-repository-label">${group.label}</span>
        <button
          ${this.hints.button({
            id: `delete-archived-group:${group.key}`,
            label: deleteLabel,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="task-archived-action-button task-delete-button"
          data-task-action="delete-archived-group"
          aria-label=${deleteLabel}
          title=${deleteLabel}
          ?disabled=${group.tasks.some((task) => !this.canChange(taskThreadId(task)))}
          @click=${(event: Event) =>
            this.requestDelete(event, {
              kind: "group",
              label: groupName,
              threadIds: group.tasks.map(taskThreadId),
            })}
        >${inlineIcon("Trash2", deleteLabel, "task-archived-action-icon")}</button>
      </div>
      <ol class="task-list">${repeat(
        group.tasks,
        (task) => taskThreadId(task),
        (task) => this.rowTemplate(task, group.key),
      )}</ol>
    </li>`;
  }

  private rowTemplate(task: ArchivedTask, repositoryKey: string) {
    const threadId = taskThreadId(task);
    const restoring = this.restoring.has(threadId);
    const deleting = this.deletions.get(threadId) === "deleting";
    const disabled = !this.canChange(threadId);
    const restoreError = this.restoreErrors.get(threadId);
    const deleteError = this.deleteErrors.get(threadId);
    const restoreLabel = restoring
      ? message(copy.restoringTitle, { title: directionalValue(task.title) })
      : restoreError
        ? message(copy.retryRestoringTitle, {
            title: directionalValue(task.title),
          })
        : message(copy.restoreTitle, { title: directionalValue(task.title) });
    const deleteLabel = deleting
      ? message(copy.deletingTitle, { title: directionalValue(task.title) })
      : deleteError
        ? message(copy.retryDeletingTitle, {
            title: directionalValue(task.title),
          })
        : message(copy.deleteTitle, { title: directionalValue(task.title) });
    const unavailable = message(
      copy.conversationUnavailableRestoreNotAvailable,
    );
    const restore =
      task.conversationAvailable !== false
        ? html`<button
            ${this.hints.button({
              id: `restore-archived-task:${threadId}`,
              label: restoreLabel,
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            })}
            type="button"
            class="task-archived-action-button${restoring ? " is-loading" : ""}"
            data-task-action="restore-archived-task"
            data-thread-id=${threadId}
            aria-label=${restoreLabel}
            title=${
              restoring
                ? message(copy.restoringTask)
                : (restoreError?.message ?? message(copy.restoreTask))
            }
            ?disabled=${disabled}
            @click=${(event: Event) => this.requestRestore(event, threadId)}
          >${inlineIcon(
            restoring ? "LoaderCircle" : "ArchiveRestore",
            restoreLabel,
            "task-archived-action-icon",
          )}</button>`
        : html`<span
            class="task-archived-unavailable-status"
            role="img"
            aria-label=${unavailable}
            title=${unavailable}
          >${inlineIcon(
            "TriangleAlert",
            unavailable,
            "task-archived-unavailable-icon",
          )}</span>`;
    const failure = deleteError ?? restoreError;
    return html`<li
      class="task-archived-row"
      data-thread-id=${threadId}
      data-task-list-key=${repositoryKey}
    >
      <div class="task-archived-copy" title=${task.title}>
        <span class="task-row-title">${task.title}</span>
        <span class="task-row-indicators">${
          task.worktree?.linked
            ? html`<span
                class="task-row-worktree"
                title=${taskWorktreeLabel(task)}
              >${inlineIcon(
                "GitBranch",
                message(copy.linkedWorktreeRetained),
                "task-row-worktree-icon",
              )}</span>`
            : nothing
        }${rowMeta(task)}</span>
      </div>
      <div class="task-archived-actions">
        ${restore}
        <button
          ${this.hints.button({
            id: `delete-archived-task:${threadId}`,
            label: deleteLabel,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="task-archived-action-button task-delete-button${
            deleting ? " is-loading" : ""
          }"
          data-task-action="delete-archived-task"
          data-thread-id=${threadId}
          aria-label=${deleteLabel}
          title=${
            deleting
              ? message(copy.deletingTask)
              : (deleteError?.message ?? message(copy.permanentlyDeleteTask))
          }
          ?disabled=${disabled}
          @click=${(event: Event) => this.requestDelete(event, { kind: "task", threadId, title: task.title })}
        >${inlineIcon(
          deleting ? "LoaderCircle" : "Trash2",
          deleteLabel,
          "task-archived-action-icon",
        )}</button>
      </div>
      ${
        failure
          ? html`<p class="task-archived-action-error" role="alert"
            >${failure.message}</p
          >`
          : nothing
      }
    </li>`;
  }

  private paginationTemplate() {
    if (!this.nextCursor && !this.loadingMore && !this.loadMoreError) {
      return nothing;
    }
    const label = this.loadingMore
      ? message(copy.loadingMoreArchivedTasks)
      : this.loadMoreError
        ? message(copy.retryLoadingMoreArchivedTasks)
        : message(copy.loadMoreArchivedTasks);
    return html`<div class="task-list-pagination">
      ${
        this.loadMoreError
          ? html`<p class="task-list-pagination-error"
            >${this.loadMoreError.message}</p
          >`
          : nothing
      }
      <button
        ${this.hints.button({
          id: "load-more",
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        })}
        type="button"
        class="task-secondary-button"
        data-task-action="load-more-archived-tasks"
        ?disabled=${this.loadingMore || this.taskOperations.blocked}
        @click=${this.loadMore}
      >${label}</button>
    </div>`;
  }

  // A Task can change only while the list can reach the server and nothing
  // else is changing it.
  private canChange(threadId: string) {
    return (
      !this.restoring.has(threadId) &&
      !this.deletions.has(threadId) &&
      this.mutationsAvailable
    );
  }

  private get mutationsAvailable() {
    return (
      !isTaskTransportStale(this.transportState) && !this.taskOperations.blocked
    );
  }

  private requestRestore(event: Event, threadId: string) {
    event.stopPropagation();
    if (!this.taskOperations.blocked) {
      void this.restoreThread(threadId);
    }
  }

  private requestDelete(event: Event, target: ArchivedDeleteTarget) {
    event.stopPropagation();
    if (this.taskOperations.blocked) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<ArchivedTaskListIntent>(TASK_NAVIGATOR_INTENT_EVENT, {
        bubbles: true,
        composed: true,
        detail: { type: "delete-archived-tasks", target },
      }),
    );
  }

  private retry(event: Event) {
    event.stopPropagation();
    if (!this.taskOperations.blocked) {
      void this.loadArchived({ force: true });
    }
  }

  private loadMore(event: Event) {
    event.stopPropagation();
    if (!this.taskOperations.blocked) {
      void this.loadMoreArchived();
    }
  }

  private async performLoad() {
    const requestId = ++this.requestId;
    this.deletedDuringRead.clear();
    this.loading = true;
    this.loadingMore = false;
    this.error = null;
    this.loadMoreError = null;
    this.draw();
    try {
      const response = await getArchivedTasks();
      if (requestId !== this.requestId) {
        return null;
      }
      this.archivedTasks = this.survivingTasks(response.tasks ?? []);
      this.nextCursor = response.nextCursor ?? null;
      this.loading = false;
      this.loaded = true;
      this.settle();
      return response;
    } catch (error) {
      if (requestId !== this.requestId) {
        return null;
      }
      this.loading = false;
      this.error = asError(error);
      this.archivedTasks = [];
      this.loaded = false;
      this.settle();
      return null;
    }
  }

  private async loadMoreArchived() {
    const cursor = this.nextCursor;
    if (
      this.taskOperations.blocked ||
      !cursor ||
      this.loading ||
      this.loadingMore
    ) {
      return null;
    }
    const requestId = ++this.requestId;
    this.deletedDuringRead.clear();
    this.loadingMore = true;
    this.loadMoreError = null;
    this.draw();
    try {
      const response = await getArchivedTasks(cursor);
      if (requestId !== this.requestId) {
        return null;
      }
      this.archivedTasks = mergeTaskListPage(
        this.archivedTasks,
        this.survivingTasks(response.tasks ?? []),
      );
      this.nextCursor = response.nextCursor ?? null;
      this.loadingMore = false;
      this.draw();
      return response;
    } catch (error) {
      if (requestId !== this.requestId) {
        return null;
      }
      this.loadingMore = false;
      this.loadMoreError = asError(error);
      this.draw();
      return null;
    }
  }

  // A read started before DELETE succeeded can still include the deleted Task.
  private survivingTasks(tasks: ArchivedTask[]) {
    return tasks.filter(
      (task) => !this.deletedDuringRead.has(taskThreadId(task)),
    );
  }

  // The first answer, either way, is announced once after drawing it.
  private settle() {
    const first = !this.settled;
    this.settled = true;
    this.draw();
    if (first) {
      this.dispatchEvent(
        new CustomEvent(ARCHIVED_TASK_LIST_INITIAL_SETTLED_EVENT, {
          bubbles: true,
        }),
      );
    }
  }
}

// When the archived Task last finished, or was last active.
function rowMeta(task: ArchivedTask) {
  const ms = task.lastCompletedMs ?? task.recencyMs ?? task.updatedMs;
  const date = new Date(ms);
  const age = formatRelativeAgePresentation(ms);
  return html`<time
    class="task-row-meta task-row-time"
    dir="ltr"
    datetime=${Number.isNaN(date.getTime()) ? "" : date.toISOString()}
    aria-label=${age.label}
  >${age.text}</time>`;
}

function asError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error));
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-archived-task-list": CaffoldArchivedTaskList;
  }

  interface HTMLElementEventMap {
    [ARCHIVED_TASK_LIST_STATE_EVENT]: CustomEvent<ArchivedTaskListState>;
    [ARCHIVED_TASK_RESTORED_EVENT]: CustomEvent<ArchivedTaskRestoredDetail>;
  }
}
