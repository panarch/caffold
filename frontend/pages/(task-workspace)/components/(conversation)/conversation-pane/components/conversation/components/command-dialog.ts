import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { getCommandOutput, type TaskEvent } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { mergeScrollSurfaceScopes, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./command-dialog.locale.js";
import "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import {
  dedupeCanonicalEvents,
  eventIdentityKey,
  type TargetedAutomaticApproval,
} from "#app/pages/(task-workspace)/task-events.js";
import {
  formatDate,
  formatDuration,
  formatStatus,
  taskEventObservedMs,
} from "#app/pages/(task-workspace)/task-format.js";
import { isApprovalForCommand, runStatus } from "../runs.js";
import "./code-block.js";
import type { CaffoldCodeBlock } from "./code-block.js";

import styles from "./command-dialog.css.js";

// One command as the dialog shows it, while it runs or once it has ended.
interface CommandView {
  key: string;
  command: string;
  cwd: string;
  status: string;
  output: string;
  fullOutputId: string | null;
  exitCode: number | null;
  durationMs: number | null;
  createdMs: number | null;
  approvals: TargetedAutomaticApproval[];
}

interface StoredOutput {
  itemId: string;
  request: AbortController;
  result: { text: string } | "failed" | null;
}

/**
 * A command a Task's agent ran, with its whole output, over the Task screen.
 * The dialog follows the same command while it is open, so how a running
 * command ends and what it printed appear in place. It belongs to one Task
 * and closes when another Task opens.
 */
@customElement("caffold-command-dialog")
export class CaffoldCommandDialog extends CaffoldElement {
  @property({ attribute: false })
  accessor taskId = "";

  static override styles = styles;

  private command: CommandView | null = null;
  private stored: StoredOutput | null = null;
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly content = new DrawnRef<CaffoldContentDialog>(this);
  private readonly body = new DrawnRef<HTMLDivElement>(this);
  private readonly output = new DrawnRef<CaffoldCodeBlock>(this);
  // Counts the times a command was opened, so each opening, of the same
  // command too, draws a fresh output block while following the open command
  // keeps it.
  private openings = 0;

  openCommand(key: string, events: TaskEvent[], opener: HTMLButtonElement) {
    const command = commandView(key, events);
    if (!command) return;

    this.cancelOutput();
    this.showCommand(command);
    this.openings += 1;
    this.requestUpdate();
    this.performUpdate();
    this.content.value?.show({ opener });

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
    if (!open || !this.content.value?.open) {
      return;
    }

    const next = commandView(open.key, events);
    if (next) {
      this.showCommand(next);
      this.requestUpdate();
    }
  }

  private showCommand(command: CommandView) {
    this.command = command;
    const itemId = command.fullOutputId;
    if (this.stored?.itemId === itemId) return;

    this.cancelOutput();
    if (!itemId) return;
    const request = new AbortController();
    this.stored = { itemId, request, result: null };
    void this.loadOutput(this.stored);
  }

  private async loadOutput(stored: StoredOutput) {
    try {
      const text = await getCommandOutput(
        this.taskId,
        stored.itemId,
        stored.request.signal,
      );
      stored.result = { text };
    } catch {
      stored.result = "failed";
    }
    if (this.stored === stored) this.requestUpdate();
  }

  private cancelOutput() {
    this.stored?.request.abort();
    this.stored = null;
  }

  private closed() {
    this.cancelOutput();
    this.command = null;
    this.requestUpdate();
  }

  override disconnectedCallback() {
    this.cancelOutput();
    super.disconnectedCallback();
  }

  // Leaving the Task does not return focus to a conversation that is no
  // longer the one in front of the user.
  dismiss() {
    this.cancelOutput();
    this.content.value?.close(undefined, { focusOpener: false });
  }

  keyboardNavigationContexts() {
    const output = () =>
      this.output.value?.isConnected ? this.output.value : null;

    return (
      this.content.value?.keyboardNavigationContexts({
        actionHints: (pull) =>
          output()?.actionHintScope({
            ...pull,
            scopeId: `${pull.scopeId}:output`,
          }),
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
      }) ?? []
    );
  }

  override render() {
    const command = this.command;
    const statusLabel = command
      ? (STATUS_LABELS[command.status] ?? formatStatus(command.status))
      : "";
    const taskId = this.taskId;
    return html`<caffold-content-dialog
      ${drawn(this.content)}
      @close=${this.closed}
      .heading=${message(copy.commandOutput)}
      .subheading=${statusLabel}
      .closeLabel=${message(copy.closeCommandOutput)}
      .keyboardId=${
        taskId ? `task-command:${encodeURIComponent(taskId)}` : "task-command"
      }
      data-command-status=${command ? command.status : nothing}
    >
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
              commandTemplate(command, statusLabel, this.stored?.result, {
                surfaces: this.surfaces,
                output: this.output,
                clipRoots: () => [this.body.value],
              }),
            )
          : nothing
      }</div>
    </caffold-content-dialog>`;
  }
}

// What the command's output is drawn with: the code block the dialog's
// keyboard contexts reach, and the Scroll surface of the note an empty output
// leaves.
interface CommandOutputParts {
  surfaces: ScrollSurfaces;
  output: DrawnRef<CaffoldCodeBlock>;
  clipRoots: () => Array<Element | undefined>;
}

function commandTemplate(
  command: CommandView,
  statusLabel: string,
  stored: StoredOutput["result"] | undefined,
  { surfaces, output, clipRoots }: CommandOutputParts,
) {
  const text = stored && stored !== "failed" ? stored.text : command.output;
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
      ${command.approvals.map(approvalTemplate)}
    </dl>
    <section
      class="task-command-dialog-output"
      aria-labelledby="task-command-output-title"
    >
      <h3 id="task-command-output-title">${message(copy.output)}</h3>
      ${stored === "failed" ? html`<div role="status">${message(copy.fullOutputUnavailable)}</div>` : nothing}
      ${
        stored === null
          ? html`<div role="status">${message(copy.loadingOutput)}</div>`
          : text
            ? html`<caffold-code-block
              ${drawn(output)}
              .label=${message(copy.plainText)}
              .text=${text}
              .complete=${command.status !== "inProgress"}
            ></caffold-code-block>`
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

function approvalTemplate({ payload, observedMs }: TargetedAutomaticApproval) {
  const { provider, concern } = payload.reviewed;

  return html`<div>
    <dt>${message(copy.automaticApproval)}</dt>
    <dd>
      <bdi>${provider}</bdi> · ${message(copy.confirmationNeeded, {
        percent: Math.round(concern * 100),
      })} · <time>${formatDate(observedMs)}</time>
    </dd>
  </div>`;
}

// The command as its row reads it: a declined command did not complete, and
// one still running says what the agent reports.
function commandView(key: string, events: TaskEvent[]): CommandView | null {
  const canonical = dedupeCanonicalEvents(events);
  const event = canonical.find(
    (entry) =>
      entry.type === "command_execution" && eventIdentityKey(entry) === key,
  );
  if (!event) return null;

  const payload = event.payload ?? {};
  return {
    key,
    command: `${payload.command ?? ""}`.trim(),
    cwd: `${payload.cwd ?? ""}`.trim(),
    status: runStatus(event) || "unknown",
    output: `${payload.output ?? ""}`,
    fullOutputId: payload.outputTruncated ? (payload.itemId ?? null) : null,
    exitCode: finiteNumber(payload.exitCode),
    durationMs: finiteNumber(payload.durationMs),
    createdMs: taskEventObservedMs(event),
    approvals: canonical.filter((entry) => isApprovalForCommand(entry, event)),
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
    "caffold-command-dialog": CaffoldCommandDialog;
  }
}
