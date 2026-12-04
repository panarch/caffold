import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { TaskEvent } from "#app/api.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import { copy } from "./command-dialog.locale.js";
import "#app/keyboard-navigation/components/presentation.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeScrollSurfaceScopes, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { dedupeCanonicalEvents, eventIdentityKey } from "#tasks/task-events.js";
import {
  formatDate,
  formatDuration,
  formatStatus,
  taskEventObservedMs,
} from "#tasks/task-format.js";
import { commandResult, isFinishedCommand } from "../finished-runs.js";
import "./code-block.js";
import type { CaffoldTaskCodeBlock } from "./code-block.js";

import styles from "./command-dialog.css.js";

// One command as the dialog shows it, while it runs or once it has ended.
interface CommandView {
  key: string;
  command: string;
  cwd: string;
  status: string;
  output: string;
  exitCode: number | null;
  durationMs: number | null;
  createdMs: number | null;
}

/**
 * A command a Task's agent ran, with its whole output, over the Task screen.
 * The dialog follows the same command while it is open, so how a running
 * command ends and what it printed appear in place. It belongs to one Task
 * and closes when another Task opens.
 */
@customElement("caffold-task-command-dialog")
export class CaffoldTaskCommandDialog extends CaffoldElement {
  @property({ attribute: false })
  accessor threadId = "";

  static override styles = styles;

  private command: CommandView | null = null;
  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly dialog = new DrawnRef<HTMLDialogElement>(this);
  private readonly body = new DrawnRef<HTMLDivElement>(this);
  private readonly output = new DrawnRef<CaffoldTaskCodeBlock>(this);
  // Counts the times a command was opened, so each opening, of the same
  // command too, draws a fresh output block while following the open command
  // keeps it.
  private openings = 0;

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
  }

  openCommand(event: TaskEvent) {
    this.command = commandView(event);
    this.openings += 1;
    this.requestUpdate();
    this.performUpdate();
    const dialog = this.dialog.value;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    // A new command starts at its top; its output block is a new one.
    const body = this.body.value;
    if (body) {
      body.scrollTop = 0;
      body.scrollLeft = 0;
    }
  }

  // The newest report of the open command, from the events the conversation
  // was just given, drawn into what is already open so the reader keeps their
  // place. A command no longer among them keeps what was last shown.
  follow(events: TaskEvent[]) {
    const open = this.command;
    if (!open || !this.dialog.value?.open) {
      return;
    }
    const next = dedupeCanonicalEvents(events).find(
      (event) =>
        event.type === "command_execution" &&
        eventIdentityKey(event) === open.key,
    );
    if (next) {
      this.command = commandView(next);
      this.requestUpdate();
    }
  }

  dismiss() {
    const dialog = this.dialog.value;
    if (dialog?.open) {
      dialog.close();
    }
  }

  keyboardNavigationContexts() {
    const output = () =>
      this.output.value?.isConnected ? this.output.value : null;
    return this.keyboard.contexts({
      actionHints: (pull) =>
        mergeActionHintScopes(
          this.hints.scope(pull),
          output()?.actionHintScope({
            ...pull,
            scopeId: `${pull.scopeId}:output`,
          }),
        ),
      scroll: (pull) =>
        mergeScrollSurfaceScopes(
          this.surfaces.scope(pull),
          output()?.scrollSurfaceScope({
            ...pull,
            scopeId: `${pull.scopeId}:output`,
            label: message(copy.commandOutput),
            clipRoots: [
              ...(this.body.value ? [this.body.value] : []),
              ...(pull.clipRoots ?? []),
            ],
          }),
        ),
    });
  }

  override render() {
    const command = this.command;
    const statusLabel = command
      ? (STATUS_LABELS[command.status] ?? formatStatus(command.status))
      : "";
    const closeLabel = message(copy.closeCommandOutput);
    const closeIcon = inlineIcon(
      "X",
      closeLabel,
      "task-command-dialog-close-icon",
    );
    const threadId = this.threadId;
    return html`<dialog
      ${drawn(this.dialog)}
      ${this.keyboard.modal({
        id: threadId
          ? `task-command:${encodeURIComponent(threadId)}`
          : "task-command",
      })}
      aria-labelledby="task-command-dialog-title"
      data-command-status=${command ? command.status : nothing}
      @click=${this.closeFromBackdrop}
    >
      <article class="task-command-dialog-card">
        <header class="task-command-dialog-header">
          <div>
            <h2 id="task-command-dialog-title">${message(copy.commandOutput)}</h2>
            <p data-command-dialog-status>${statusLabel}</p>
          </div>
          <button
            ${this.hints.button({
              id: "close",
              label: closeLabel,
              action: ACTION_HINT_ACTION.DIALOG_BUTTON,
            })}
            type="button"
            class="task-command-dialog-close"
            data-command-dialog-action="close"
            title=${closeLabel}
            aria-label=${closeLabel}
            @click=${this.dismiss}
          >${closeIcon}</button>
        </header>
        <div
          ${drawn(this.body)}
          ${this.surfaces.surface({
            id: "body",
            label: () => message(copy.commandDialog),
            clipRoots: () => [this.body.value],
          })}
          class="task-command-dialog-body"
          data-command-dialog-body
        >${
          command
            ? keyed(
                this.openings,
                commandTemplate(command, statusLabel, {
                  surfaces: this.surfaces,
                  output: this.output,
                  clipRoots: () => [this.body.value],
                }),
              )
            : nothing
        }</div>
      </article>
      <caffold-keyboard-navigation-presentation
        ${this.keyboard.presentation()}
      ></caffold-keyboard-navigation-presentation>
    </dialog>`;
  }

  private closeFromBackdrop(event: Event) {
    if (event.target === this.dialog.value) {
      this.dismiss();
    }
  }
}

// What the command's output is drawn with: the code block the dialog's
// keyboard contexts reach, and the Scroll surface of the note an empty output
// leaves.
interface CommandOutputParts {
  surfaces: ScrollSurfaces;
  output: DrawnRef<CaffoldTaskCodeBlock>;
  clipRoots: () => Array<Element | undefined>;
}

function commandTemplate(
  command: CommandView,
  statusLabel: string,
  { surfaces, output, clipRoots }: CommandOutputParts,
) {
  const noOutput =
    command.status === "inProgress"
      ? message(copy.noOutputYet)
      : message(copy.noOutput);
  return html`<dl class="task-command-dialog-details">
      <div>
        <dt>${message(copy.command)}</dt>
        <dd dir=${command.command ? "ltr" : "auto"}><code>${command.command || message(copy.commandUnavailable)}</code></dd>
      </div>
      ${
        command.cwd
          ? html`<div>
            <dt>${message(copy.workingDirectory)}</dt>
            <dd dir="ltr"><code>${command.cwd}</code></dd>
          </div>`
          : nothing
      }
      <div><dt>${message(copy.status)}</dt><dd>${statusLabel}</dd></div>
      ${
        command.durationMs !== null
          ? html`<div>
            <dt>${message(copy.duration)}</dt>
            <dd>${formatDuration(command.durationMs)}</dd>
          </div>`
          : nothing
      }
      ${
        command.exitCode !== null
          ? html`<div>
            <dt>${message(copy.exitCode)}</dt>
            <dd><code>${command.exitCode}</code></dd>
          </div>`
          : nothing
      }
      ${
        command.createdMs !== null
          ? html`<div>
            <dt>${message(copy.timelineTime)}</dt>
            <dd><time>${formatDate(command.createdMs)}</time></dd>
          </div>`
          : nothing
      }
    </dl>
    <section
      class="task-command-dialog-output"
      aria-labelledby="task-command-output-title"
    >
      <h3 id="task-command-output-title">${message(copy.output)}</h3>
      ${
        command.output
          ? html`<caffold-task-code-block
              ${drawn(output)}
              .label=${message(copy.plainText)}
              .text=${command.output}
            ></caffold-task-code-block>`
          : html`<pre
              ${surfaces.surface({
                id: "output",
                label: () => message(copy.commandOutput),
                axes: ["horizontal"],
                clipRoots,
              })}
            >${noOutput}</pre>`
      }
    </section>`;
}

// The command as its row reads it: a declined command did not complete, and
// one still running says what the agent reports.
function commandView(event: TaskEvent): CommandView {
  const payload = event.payload ?? {};
  return {
    key: eventIdentityKey(event),
    command: `${payload.command ?? ""}`.trim(),
    cwd: `${payload.cwd ?? ""}`.trim(),
    status: isFinishedCommand(event)
      ? commandResult(event)
      : `${payload.status ?? ""}`.trim() || "unknown",
    output: `${payload.output ?? ""}`,
    exitCode: finiteNumber(payload.exitCode),
    durationMs: finiteNumber(payload.durationMs),
    createdMs: taskEventObservedMs(event),
  };
}

const STATUS_LABELS: Record<string, string> = {
  get completed() {
    return message(copy.completed);
  },
  get failed() {
    return message(copy.failed);
  },
  get declined() {
    return message(copy.declined);
  },
  get inProgress() {
    return message(copy.inProgress);
  },
};

function finiteNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-command-dialog": CaffoldTaskCommandDialog;
  }
}
