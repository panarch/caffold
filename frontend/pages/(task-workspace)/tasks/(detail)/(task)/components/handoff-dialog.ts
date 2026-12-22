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
  handoffTask,
  type TaskResponseError,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { localizedError, message } from "#app/localization.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./handoff-dialog.locale.js";
import "#components/form-dialog.js";
import type { TaskCreatedHandoff } from "#app/pages/(task-workspace)/tasks/layout.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import "#app/pages/(task-workspace)/components/(conversation)/turn-options.js";
import type { CaffoldTurnOptions } from "#app/pages/(task-workspace)/components/(conversation)/turn-options.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./handoff-dialog.css.js";

interface Source {
  taskId: string;
  cwd: string;
  managed: boolean;
  targetProvider: string;
}

type State =
  | { phase: "closed" }
  | { phase: "choosing" | "creating"; source: Source; error: Error | null };

/** Closed accepts open, choosing accepts replacement/open or submit, and
 * creating accepts completion/failure. Success and deactivation may close from
 * any phase; user dismissal is held while creating. Request generations reject
 * completion after deactivation, replacement or disconnect. Provider work and
 * the created Task's first submission remain with their existing owners.
 */
@customElement("caffold-task-handoff-dialog")
export class CaffoldTaskHandoffDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".handoff-dialog-button"),
    scopedStyle(actionIcon, ".handoff-dialog-button-icon"),
    styles,
  ];

  private state: State = { phase: "closed" };
  private generation = 0;
  private ready = false;
  private created: (CreatedTask & { prompt: string }) | null = null;
  private createdOptions: ReturnType<
    CaffoldTurnOptions["submissionOptions"]
  > | null = null;

  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);
  private readonly options = new DrawnRef<CaffoldTurnOptions>(this);
  private readonly hints = new ActionHints(this);

  async open(source: Source, opener?: HTMLElement | null) {
    if (this.state.phase === "creating") return;
    this.generation += 1;
    this.created = null;
    this.createdOptions = null;
    this.ready = false;
    this.transition({ phase: "choosing", source, error: null });
    await this.updateComplete;
    if (this.state.phase !== "choosing" || this.state.source !== source) return;
    this.options.value?.reset({
      cwd: source.cwd,
      initialSelection: { provider: source.targetProvider },
      placement: "below",
    });
    this.dialog.value?.show({ opener });
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.options.value?.actionHintScope(pull),
    );
  }

  keyboardNavigationContexts() {
    const own =
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.actionHintScope(pull),
      }) ?? [];
    return mergeKeyboardNavigationContexts(
      own,
      ...own.map(
        ({ id }) =>
          this.options.value?.keyboardNavigationContexts({ scopeId: id }) ?? [],
      ),
    );
  }

  retainFor(taskId: string | undefined) {
    if (this.state.phase !== "closed" && this.state.source.taskId !== taskId) {
      this.deactivate();
    }
  }

  deactivate() {
    this.generation += 1;
    this.options.value?.hidePopovers();
    this.transition({ phase: "closed" });
    this.dialog.value?.close(undefined, { focusOpener: false });
  }

  override disconnectedCallback() {
    this.deactivate();
    super.disconnectedCallback();
  }

  override render() {
    const state = this.state;
    const pending = state.phase === "creating";
    const source = state.phase !== "closed" ? state.source : null;
    const error = state.phase !== "closed" ? state.error : null;
    const createdTaskId = (error as TaskResponseError | null)?.createdTaskId;

    return html`<caffold-form-dialog ${drawn(this.dialog)} divided .heading=${message(copy.continueWithAnotherAgent)}
      .keyboardId=${"task-handoff"} .busy=${pending}
      @cancel=${(event: Event) => {
        if (pending) event.preventDefault();
      }} @close=${this.closed}>
      <p slot="description">${message(copy.selectedModelReadsPreviousTaskSHistoryAndCurrent)}</p>
      <p slot="description" class="path">${message(copy.workingDirectoryCwd, { cwd: source?.cwd })}</p>
      <p slot="description">${source?.managed ? message(copy.worktreeMovesNewTaskPreviousTaskRemainsAvailableFor) : message(copy.newTaskUsesDirectoryPreviousTaskRemainsUsable)}</p>
      <caffold-turn-options ${drawn(this.options)} ?hidden=${!source} @caffold:turn-options-change=${this.optionsChanged}></caffold-turn-options>
      ${error ? html`<p class="error" role="alert">${error.message}</p>` : nothing}
      ${createdTaskId ? html`<a ${this.hints.link({ id: "open-created", label: message(copy.openCreatedTask), action: ACTION_HINT_ACTION.LINK_OPEN })} href=${`/tasks/${encodeURIComponent(createdTaskId)}`}>${message(copy.openCreatedTask)}</a>` : nothing}
      <button slot="actions" type="button" class="handoff-dialog-button" value="cancel" ?disabled=${pending}
        ${this.hints.button({ id: "cancel", label: message(copy.cancel), action: ACTION_HINT_ACTION.DIALOG_BUTTON })}>${inlineIcon("X", "", "handoff-dialog-button-icon")}${message(copy.cancel)}</button>
      <button slot="actions" type="button" class="handoff-dialog-button" data-emphasis="primary" ?disabled=${pending || (!this.created && !this.ready) || Boolean(createdTaskId)} @click=${this.submit}
        ${this.hints.button({ id: "continue", label: message(copy.continueWithSelectedAgent), action: ACTION_HINT_ACTION.DIALOG_BUTTON })}
      >${inlineIcon("ArrowRight", "", "handoff-dialog-button-icon")}${pending ? message(copy.preparing) : this.created ? message(copy.openContinuedTask) : message(copy.continueWithSelectedAgent)}</button>
    </caffold-form-dialog>`;
  }

  private transition(next: State) {
    const from = this.state.phase;
    const to = next.phase;
    const edges = {
      closed: ["closed", "choosing"],
      choosing: ["choosing", "creating", "closed"],
      creating: ["choosing", "closed"],
    };
    const allowed = edges[from].includes(to);
    if (!allowed)
      throw new Error(`Invalid handoff dialog transition: ${from} -> ${to}`);
    this.state = next;
    this.requestUpdate();
  }

  private optionsChanged() {
    this.ready = this.options.value?.readyForSubmission() ?? false;
    this.requestUpdate();
  }

  private submit() {
    void this.start();
  }

  private async start() {
    if (
      this.state.phase !== "choosing" ||
      (!this.created && !this.ready) ||
      !this.options.value
    )
      return;

    const source = this.state.source;
    const generation = this.generation;
    const options =
      this.createdOptions ?? this.options.value.submissionOptions();
    this.transition({ phase: "creating", source, error: null });
    this.options.value.setContext({
      cwd: source.cwd,
      locked: true,
      placement: "below",
    });
    try {
      const created =
        this.created ?? (await handoffTask(source.taskId, options));
      if (generation !== this.generation || !this.isConnected) return;

      this.created = created;
      this.createdOptions = options;
      const handoff: TaskCreatedHandoff = {
        created,
        submission: {
          submissionId: `handoff:${created.activeTask.taskId}`,
          prompt: created.prompt,
          attachments: [],
          options,
        },
        adopted: false,
      };
      this.dispatchEvent(
        new CustomEvent<TaskCreatedHandoff>("caffold:task-created", {
          bubbles: true,
          composed: true,
          detail: handoff,
        }),
      );
      if (!handoff.adopted)
        throw localizedError(copy.taskWasCreatedButCouldNotBeOpenedRetry);
      if (generation !== this.generation) return;
      this.options.value?.hidePopovers();
      this.transition({ phase: "closed" });
      this.dialog.value?.close("continued");
    } catch (failure) {
      if (generation !== this.generation || !this.isConnected) return;
      const error =
        failure instanceof Error ? failure : new Error(String(failure));
      if (!this.created && !("status" in error)) {
        error.message += message(
          copy.creationResultUnknownCheckTaskListBeforeRetrying,
        );
      }
      this.transition({ phase: "choosing", source, error });
      this.options.value?.setContext({
        cwd: source.cwd,
        locked: Boolean(this.created),
        placement: "below",
      });
    }
  }

  private closed() {
    if (this.state.phase === "creating") return;
    this.options.value?.hidePopovers();
    this.transition({ phase: "closed" });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-handoff-dialog": CaffoldTaskHandoffDialog;
  }
}
