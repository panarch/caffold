import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { localizedError, message } from "#app/localization.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./update-task-dialog.locale.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import "#app/pages/(task-workspace)/components/(conversation)/turn-options.js";
import type { CaffoldUpdateStatus } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type {
  CaffoldTurnOptions,
  TurnOptionsSelection,
} from "#app/pages/(task-workspace)/components/(conversation)/turn-options.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";
import type { TaskStartIntent } from "../task-create-intent-event.js";
import { TASK_CREATE_INTENT_EVENT } from "../task-create-intent-event.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./update-task-dialog.css.js";

const RESTART_NOTICE =
  copy.runningTasksKeepGoingWhileCaffoldRestartsClaudeSessions;
const PERMISSION_HINT = copy.letAgentRecoverCaffoldEvenIfRestoreFailsChoose;

// The update an update Task runs: the version it goes to, the directory it
// runs in, and the command.
export interface UpdateTask {
  to: string;
  cwd: string;
  command: string;
}

/**
 * Starts a Task in which an agent updates Caffold and stays with it. The
 * dialog confirms the update and chooses the agent; the workspace creates the
 * Task through the Tasks page, as Start Task does.
 *
 * The workspace opens it and shows it at once, so it draws in place.
 */
@customElement("caffold-update-task-dialog")
export class CaffoldUpdateTaskDialog extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".update-task-dialog-button"),
    scopedStyle(actionIcon, ".update-task-dialog-button-icon"),
    styles,
  ];

  private updateTask: UpdateTask | null = null;
  // Turn options load the agents' models as soon as they connect, so they
  // exist only while the dialog is open.
  private choosing = false;
  private ready = false;
  private pending = false;
  private error: Error | null = null;
  private createRequestId = 0;

  private readonly hints = new ActionHints(this);
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);
  private readonly turnOptions = new DrawnRef<CaffoldTurnOptions>(this);

  /**
   * Opens for an update the server offers: `status` is its update status with
   * an `updateTask`, and `composerSettings` are the update Section's last
   * turn settings, if it has any.
   */
  open({
    status,
    composerSettings,
    opener,
  }: {
    status?: CaffoldUpdateStatus | null;
    composerSettings?: unknown;
    opener?: unknown;
  } = {}) {
    const update = updateTaskFrom(status);
    if (!update) {
      return false;
    }
    this.updateTask = update;
    this.createRequestId += 1;
    this.pending = false;
    this.error = null;
    this.choosing = true;
    this.draw();
    this.turnOptions.value?.reset({
      cwd: update.cwd,
      initialSelection: normalizeComposerSettings(composerSettings) ?? {},
      placement: "below",
    });
    this.updateSetup();
    this.dialog.value?.show({
      opener: opener instanceof HTMLElement ? opener : null,
    });
    return true;
  }

  actionHintScope(pull: ActionHintPull = {}) {
    const own = this.hints.scope(pull);
    const turnScope = this.turnOptions.value?.actionHintScope({
      scopeId: pull.scopeId,
      clipRoots: pull.clipRoots,
    });
    return mergeActionHintScopes(
      own,
      turnScope && { ...turnScope, blocked: this.pending },
    );
  }

  keyboardNavigationContexts() {
    const contexts =
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.actionHintScope(pull),
      }) ?? [];
    return mergeKeyboardNavigationContexts(
      contexts,
      ...contexts.map(
        ({ id }) =>
          this.turnOptions.value?.keyboardNavigationContexts({ scopeId: id }) ??
          [],
      ),
    );
  }

  override render() {
    const update = this.updateTask;
    const outcome = update
      ? message(copy.agentRunsUpdateInNewTaskIfDoesNot, { to: update.to })
      : "";
    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        divided
        .heading=${update ? message(copy.updateCaffold, { to: update.to }) : ""}
        .keyboardId=${"caffold-update-task"}
        .busy=${this.pending}
        @cancel=${this.holdWhilePending}
        @close=${this.handleClose}
      >
        <p slot="description" data-update-task-outcome>${outcome}</p>
        <p slot="description">${message(RESTART_NOTICE)}</p>
        ${
          this.choosing
            ? html`<caffold-turn-options
                ${drawn(this.turnOptions)}
                @caffold:turn-options-change=${this.updateSetup}
                @caffold:open-settings=${this.leaveForSettings}
              ></caffold-turn-options>`
            : nothing
        }
        <p class="update-task-dialog-permission-hint">${message(PERMISSION_HINT)}</p>
        <div class="update-task-dialog-error" aria-live="assertive">${
          this.error ? html`<p role="alert">${this.error.message}</p>` : nothing
        }</div>
        <button
          ${this.hints.button({
            id: "cancel",
            label: message(copy.cancel),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          type="button"
          value="cancel"
          class="update-task-dialog-button"
          data-update-task-dialog-action="cancel"
          ?disabled=${this.pending}
        >${inlineIcon("X", "", "update-task-dialog-button-icon")}${message(copy.cancel)}</button>
        <button
          ${this.hints.button({
            id: "start",
            label: message(copy.startUpdate),
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
          slot="actions"
          data-emphasis="primary"
          type="button"
          class="update-task-dialog-button"
          ?disabled=${this.pending || !this.ready}
          @click=${this.submit}
        >${inlineIcon("CircleArrowUp", "", "update-task-dialog-button-icon")}${this.pending ? message(copy.starting) : message(copy.startUpdate)}</button>
      </caffold-form-dialog>
    `;
  }

  private async startUpdate() {
    const turnOptions = this.turnOptions.value;
    if (
      this.pending ||
      !this.updateTask ||
      !turnOptions?.readyForSubmission()
    ) {
      return;
    }

    const requestId = ++this.createRequestId;
    const options = turnOptions.submissionOptions();
    const prompt = updateTaskPrompt(this.updateTask);
    const intent: TaskStartIntent = {
      type: "start",
      request: { cwd: this.updateTask.cwd, titleSource: prompt, ...options },
      submission: {
        submissionId: `caffold-update:${Date.now()}:${requestId}`,
        prompt,
        attachments: [],
        options,
      },
      accepted: false,
      completion: null,
    };

    this.pending = true;
    this.error = null;
    this.updateSetup();
    try {
      this.dispatchEvent(
        new CustomEvent<TaskStartIntent>(TASK_CREATE_INTENT_EVENT, {
          bubbles: true,
          composed: true,
          detail: intent,
        }),
      );
      if (!intent.accepted || !intent.completion) {
        throw localizedError(copy.anotherTaskStillBeingCreated);
      }
      await intent.completion;
      if (requestId !== this.createRequestId) {
        return;
      }
      this.pending = false;
      this.turnOptions.value?.resetSpeed();
      this.dialog.value?.close("started");
    } catch (error) {
      if (requestId !== this.createRequestId) {
        return;
      }
      this.pending = false;
      this.error = error instanceof Error ? error : new Error(`${error}`);
      this.updateSetup();
    }
  }

  // Whether the update can start follows the turn options, which lock while
  // it is being started.
  private updateSetup() {
    const turnOptions = this.turnOptions.value;
    if (!this.updateTask || !turnOptions) {
      return;
    }
    this.ready = turnOptions.readyForSubmission();
    this.draw();
    turnOptions.setContext({
      cwd: this.updateTask.cwd,
      locked: this.pending,
      placement: "below",
    });
  }

  private submit() {
    void this.startUpdate();
  }

  private holdWhilePending(event: Event) {
    if (this.pending) {
      event.preventDefault();
    }
  }

  private handleClose() {
    if (this.pending) {
      return;
    }
    this.turnOptions.value?.hidePopovers();
    this.choosing = false;
    this.draw();
  }

  // Settings opens in place of the page under the dialog, so the dialog
  // closes rather than staying over it.
  private leaveForSettings() {
    this.dialog.value?.close(undefined, { focusOpener: false });
  }

  private draw() {
    this.requestUpdate();
    this.performUpdate();
  }
}

/** What an update Task needs from the server's update status. */
export function updateTaskFrom(
  status: CaffoldUpdateStatus | null | undefined,
): UpdateTask | null {
  const to = `${status?.latestRelease?.version ?? ""}`.trim();
  const cwd = `${status?.updateTask?.cwd ?? ""}`.trim();
  const command = `${status?.updateTask?.command ?? ""}`.trim();
  if (!to || !cwd || !command || status?.runningAttempt) {
    return null;
  }
  return { to, cwd, command };
}

/**
 * The update Task's first prompt. The Task names itself from it, because a
 * Task is named by its agent on the first turn.
 */
export function updateTaskPrompt({ to, command }: UpdateTask) {
  return [
    `Update Caffold on this host to ${to}.`,
    "",
    `1. Name this Task exactly "Update Caffold to ${to}".`,
    "2. Run this command and wait for it to finish. It can take several minutes, and Caffold restarts while it runs:",
    "",
    "   ```",
    `   ${command}`,
    "   ```",
    "",
    "3. Report the result in one or two sentences.",
    "",
    'If the command is cut off, the update keeps going on its own: follow attempts/<latest>/attempt.json in this directory until its outcome is no longer "running". If it reports that the restore failed, read that attempt\'s attempt.json and log.txt, find out why Caffold is not running, and bring a working Caffold back. Do not change anything unrelated to this update.',
  ].join("\n");
}

function normalizeComposerSettings(
  settings: unknown,
): TurnOptionsSelection | null {
  if (!settings || typeof settings !== "object") {
    return null;
  }
  const { provider, model, effort, speed, permissionMode } = settings as Record<
    string,
    unknown
  >;
  return {
    modelProvider: `${provider ?? ""}`,
    model: `${model ?? ""}`,
    effort: `${effort ?? ""}`,
    speed: `${speed ?? ""}`,
    permissionMode: `${permissionMode ?? ""}`,
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-update-task-dialog": CaffoldUpdateTaskDialog;
  }
}
