import { html, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import type { TaskEvent } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import {
  type CommandPresentation,
  commandPresentation,
} from "./command/model.js";
import { copy } from "./command.locale.js";

import styles from "./command.css.js";

export interface CommandIntentDetail {
  type: "command-output";
  commandKey: string;
}

// One command an agent ran, on one row that keeps its size from when the
// command starts to when it ends, so its ending moves nothing around it. The
// whole script and its output are a dialog away. Inside a group of commands
// the group draws the frame, and the row keeps everything else.
@customElement("caffold-task-command")
export class CaffoldTaskCommand extends CaffoldElement {
  @property({ attribute: false })
  accessor event: TaskEvent | null = null;

  static override styles = styles;

  private presentation: CommandPresentation = commandPresentation(null);
  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this],
  });

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("event")) {
      this.presentation = commandPresentation(this.event);
    }
  }

  override render() {
    const presentation = this.presentation;
    return html`
      <div class="task-command-summary">
        <span
          class="task-command-summary-status"
          data-command-status=${presentation.status}
        >${presentation.statusLabel}</span>
        <code
          class="task-command-summary-label"
          dir=${presentation.commandDirection}
        >${presentation.commandLine}</code>
        <span
          class="task-command-summary-meta"
          ?hidden=${!presentation.metadata}
        >${presentation.metadata}</span>
        <button
          ${this.hints.button({
            id: "view-output",
            label: message(copy.viewOutput),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="task-command-summary-action"
          data-command-action="command-output"
          data-command-key=${presentation.commandKey}
          aria-haspopup="dialog"
          @click=${this.requestOutput}
        >${message(copy.viewOutput)}</button>
      </div>
    `;
  }

  override updated() {
    const { status, tone } = this.presentation;
    if (this.dataset.commandStatus !== status) {
      this.dataset.commandStatus = status;
    }
    if (this.dataset.commandTone !== tone) {
      this.dataset.commandTone = tone;
    }
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  private requestOutput(event: Event) {
    event.stopPropagation();
    const commandKey = this.presentation.commandKey;
    if (!commandKey) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<CommandIntentDetail>("caffold:task-command-intent", {
        bubbles: true,
        composed: true,
        detail: { type: "command-output", commandKey },
      }),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-command": CaffoldTaskCommand;
  }

  interface HTMLElementEventMap {
    "caffold:task-command-intent": CustomEvent<CommandIntentDetail>;
  }
}
