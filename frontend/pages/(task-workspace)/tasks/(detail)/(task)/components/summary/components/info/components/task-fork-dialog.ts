import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type CreatedTask,
  forkTask,
  type TaskResponseError,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { localizedError, message } from "#app/localization.js";
import {
  emptyScrollSurfaceScope,
  type ScrollSurfacePull,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./task-fork-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import type {
  CaffoldTaskDirectoryField,
  DirectoryChosenDetail,
} from "#tasks/components/directory-field.js";
import "#tasks/components/directory-field.js";
import { taskDetailId } from "#app/pages/(task-workspace)/task-identity.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";
import type { ServerPaths } from "#tasks/components/directory-path.js";
import type { TaskCreatedHandoff } from "#tasks/layout.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./task-fork-dialog.css.js";

// The Task to fork: the folder its new Task starts in unless another is
// chosen, whether it works in a worktree, and how the server names paths.
export interface TaskForkSource {
  taskId: string;
  folder: string;
  worktree: boolean;
  server: ServerPaths;
}

// A fork that failed, for the Task screen to tell whether the Task is gone.
export interface TaskForkFailedDetail {
  taskId: string;
  error: Error;
}

type State =
  | { phase: "closed" }
  | {
      phase: "choosing" | "forking";
      source: TaskForkSource;
      folder: string;
      error: Error | null;
    };

type Phase = State["phase"];

// Every allowed phase change. Choosing replaces itself when it is opened
// again or a folder is chosen; forking returns to choosing with its failure.
const EDGES: Readonly<Record<Phase, readonly Phase[]>> = Object.freeze({
  closed: ["choosing"],
  choosing: ["choosing", "forking", "closed"],
  forking: ["choosing", "closed"],
});

/**
 * Forks a Task into a folder the person chooses. The folder list stays open
 * so the dialog keeps one size while the person browses or types a path.
 *
 * Closed accepts open; choosing accepts a chosen folder, the fork, and
 * dismissal; forking accepts its completion or failure and holds dismissal.
 * Deactivation closes from any phase, and a request generation drops a
 * completion that arrives after it. A created child is kept, so a retry opens
 * that child instead of forking again.
 */
@customElement("caffold-task-fork-dialog")
export class CaffoldTaskForkDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".task-fork-dialog-button"),
    scopedStyle(actionIcon, ".task-fork-dialog-button-icon"),
    styles,
  ];

  private state: State = { phase: "closed" };
  private generation = 0;
  private created: CreatedTask | null = null;

  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);
  private readonly field = new DrawnRef<CaffoldTaskDirectoryField>(this);
  private readonly hints = new ActionHints(this);

  open(source: TaskForkSource, opener?: Element | null) {
    if (this.state.phase === "forking") {
      return;
    }
    this.generation += 1;
    this.created = null;
    this.transition({
      phase: "choosing",
      source,
      folder: source.folder,
      error: null,
    });
    this.performUpdate();
    this.syncField();
    this.dialog.value?.show({ opener });
  }

  deactivate() {
    this.generation += 1;
    this.created = null;
    this.field.value?.deactivate();
    if (this.state.phase !== "closed") {
      this.transition({ phase: "closed" });
    }
    this.dialog.value?.close(undefined, { focusOpener: false });
  }

  override disconnectedCallback() {
    this.deactivate();
    super.disconnectedCallback();
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.field.value?.actionHintScope({
        ...pull,
        scopeId: `${pull.scopeId ?? ""}:folder`,
      }),
    );
  }

  scrollSurfaceScope(pull: ScrollSurfacePull = {}) {
    return (
      this.field.value?.scrollSurfaceScope({
        ...pull,
        scopeId: `${pull.scopeId ?? ""}:folder`,
      }) ?? emptyScrollSurfaceScope()
    );
  }

  keyboardNavigationContexts() {
    return (
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.actionHintScope(pull),
        scroll: (pull) => this.scrollSurfaceScope(pull),
        // Escape in the folder's path input steps back to its list.
        editing: { escapeTarget: () => null },
      }) ?? []
    );
  }

  override render() {
    const state = this.state;
    const open = state.phase !== "closed";
    const forking = state.phase === "forking";
    const source = open ? state.source : null;
    const error = open ? state.error : null;
    const createdTaskId = (error as TaskResponseError | null)?.createdTaskId;
    let forkLabel = message(copy.forkTask);
    if (forking) {
      forkLabel = message(copy.forking);
    } else if (this.created) {
      forkLabel = message(copy.openForkedTask);
    }

    return html`<caffold-form-dialog
      ${drawn(this.dialog)}
      divided
      .heading=${message(copy.forkTask)}
      .keyboardId=${`task-fork:${source?.taskId ?? ""}`}
      .busy=${forking}
      @cancel=${this.handleCancel}
      @close=${this.handleClose}
    >
      <p slot="description">${message(copy.copiesTaskSConversationIntoNewTaskInFolder)}</p>
      <p slot="description">${
        source?.worktree
          ? message(copy.newTaskWonTHaveChangesInTaskS)
          : message(copy.filesAreNotCopied)
      }</p>
      <div class="folder">
        <span id="task-fork-folder-label">${message(copy.folder)}</span>
        <caffold-task-directory-field
          ${drawn(this.field)}
          aria-labelledby="task-fork-folder-label"
          ?inert=${forking}
          @caffold:task-directory-chosen=${this.folderChosen}
        ></caffold-task-directory-field>
      </div>
      ${error ? html`<p class="error" role="alert">${error.message}</p>` : nothing}
      ${
        createdTaskId
          ? html`<a
              ${this.hints.link({
                id: "open-created",
                label: message(copy.openForkedTask),
                action: ACTION_HINT_ACTION.LINK_OPEN,
              })}
              href=${`/tasks/${encodeURIComponent(createdTaskId)}`}
            >${message(copy.openForkedTask)}</a>`
          : nothing
      }
      <button
        ${this.hints.button({
          id: "cancel",
          label: message(copy.cancel),
          action: ACTION_HINT_ACTION.DIALOG_BUTTON,
        })}
        slot="actions"
        class="task-fork-dialog-button"
        type="button"
        value="cancel"
        ?disabled=${forking}
      >${inlineIcon("X", "", "task-fork-dialog-button-icon")}${message(copy.cancel)}</button>
      <button
        ${this.hints.button({
          id: "fork",
          label: forkLabel,
          action: ACTION_HINT_ACTION.DIALOG_BUTTON,
        })}
        slot="actions"
        data-emphasis="primary"
        type="button"
        class="task-fork-dialog-button"
        data-task-fork-action="fork"
        ?disabled=${forking || Boolean(createdTaskId)}
        @click=${this.submit}
      >${inlineIcon("Split", "", "task-fork-dialog-button-icon")}${forkLabel}</button>
    </caffold-form-dialog>`;
  }

  private transition(next: State) {
    const from = this.state.phase;
    if (!EDGES[from].includes(next.phase)) {
      throw new Error(
        `Invalid fork dialog transition: ${from} -> ${next.phase}`,
      );
    }
    this.state = next;
    this.requestUpdate();
  }

  // The field shows the chosen folder; its list stays open while the dialog
  // is.
  private syncField() {
    const state = this.state;
    if (state.phase === "closed") {
      return;
    }
    this.field.value?.setContext({
      path: state.folder,
      server: state.source.server,
      keepListOpen: true,
    });
  }

  private folderChosen(event: CustomEvent<DirectoryChosenDetail>) {
    event.stopPropagation();
    const state = this.state;
    if (state.phase !== "choosing" || this.created) {
      return;
    }
    this.transition({ ...state, folder: event.detail.path, error: null });
    this.syncField();
  }

  private submit() {
    void this.fork();
  }

  private async fork() {
    const state = this.state;
    if (
      state.phase !== "choosing" ||
      (state.error as TaskResponseError | null)?.createdTaskId
    ) {
      return;
    }

    const { source, folder } = state;
    const generation = this.generation;
    this.transition({ phase: "forking", source, folder, error: null });
    try {
      const created =
        this.created ?? (await forkTask(source.taskId, { cwd: folder }));
      if (generation !== this.generation || !this.isConnected) {
        return;
      }
      const childId = taskDetailId(created?.detail);
      if (!childId || childId === source.taskId || !created.detail.task) {
        throw localizedError(copy.agentDidNotReturnDistinctForkedTask);
      }

      this.created = created;
      const handoff: TaskCreatedHandoff = {
        created,
        submission: null,
        adopted: false,
      };
      this.dispatchEvent(
        new CustomEvent<TaskCreatedHandoff>("caffold:task-created", {
          bubbles: true,
          composed: true,
          detail: handoff,
        }),
      );
      if (!handoff.adopted) {
        throw localizedError(copy.forkedTaskWasCreatedButCouldNotBeOpened);
      }
      if (generation !== this.generation) {
        return;
      }
      this.transition({ phase: "closed" });
      this.dialog.value?.close("forked");
    } catch (failure) {
      if (generation !== this.generation || !this.isConnected) {
        return;
      }
      const error =
        failure instanceof Error ? failure : new Error(String(failure));
      if (!this.created && !(error as TaskResponseError).status) {
        error.message += message(
          copy.forkResultUnknownCheckTaskListBeforeRetrying,
        );
      }
      this.transition({ phase: "choosing", source, folder, error });
      this.dispatchEvent(
        new CustomEvent<TaskForkFailedDetail>("caffold:task-fork-failed", {
          bubbles: true,
          detail: { taskId: source.taskId, error },
        }),
      );
    }
  }

  // A fork under way cannot be dismissed.
  private handleCancel(event: Event) {
    if (this.state.phase === "forking") {
      event.preventDefault();
    }
  }

  private handleClose() {
    if (this.state.phase === "forking") {
      return;
    }
    this.generation += 1;
    this.created = null;
    this.field.value?.deactivate();
    if (this.state.phase !== "closed") {
      this.transition({ phase: "closed" });
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-fork-dialog": CaffoldTaskForkDialog;
  }

  interface HTMLElementEventMap {
    "caffold:task-fork-failed": CustomEvent<TaskForkFailedDetail>;
  }
}
