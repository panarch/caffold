import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import type { AgentCommand } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { copy } from "./command-menu.locale.js";

import styles from "./command-menu.css.js";

// The Composer's prompt as the agent's commands read it.
export interface CommandPrompt {
  commands: readonly AgentCommand[];
  prompt: string;
  // Whether the prompt field has focus and takes text.
  active: boolean;
}

export interface CommandChoice {
  name: string;
}

export interface CommandAnnouncement {
  text: string;
}

/**
 * The agent's commands whose names match what the prompt has begun, while
 * the prompt is `/` and the start of a name.
 *
 * The prompt keeps focus throughout, so the keys that move through the menu
 * reach it through `handleKey`. The prompt cannot name an option in this root
 * for a screen reader, so the menu says what is highlighted instead, for the
 * Composer's status line to announce. Its owner makes the host a manual
 * popover and places it above the prompt; the menu opens itself while it has
 * matches.
 */
@customElement("caffold-task-command-menu")
export class CaffoldTaskCommandMenu extends CaffoldElement {
  static override styles = [styles];

  private snapshot: CommandPrompt = { commands: [], prompt: "", active: false };
  // Escape closes the menu until the prompt changes.
  private closedAt: string | null = null;
  // The highlighted match, for the prompt it was moved under.
  private highlight = { prompt: "", index: 0 };
  private announced = "";

  constructor() {
    super();
    // A press anywhere in the menu, its edges included, leaves the caret in
    // the prompt.
    this.addEventListener("mousedown", keepPromptFocus);
  }

  setPrompt(snapshot: CommandPrompt) {
    const current = this.snapshot;
    if (
      snapshot.commands === current.commands &&
      snapshot.prompt === current.prompt &&
      snapshot.active === current.active
    ) {
      return;
    }
    if (snapshot.prompt !== this.closedAt) {
      this.closedAt = null;
    }
    this.snapshot = snapshot;
    this.requestUpdate();
  }

  // A key typed in the prompt, taken when it moves through, chooses from, or
  // closes the open menu.
  handleKey(event: KeyboardEvent) {
    const { matching, open, highlighted } = this.view();
    if (
      !open ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return false;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const step = event.key === "ArrowDown" ? 1 : -1;
      this.highlight = {
        prompt: this.snapshot.prompt,
        index: (highlighted + step + matching.length) % matching.length,
      };
    } else if (
      (event.key === "Enter" || event.key === "Tab") &&
      !event.shiftKey
    ) {
      this.choose(matching[highlighted].name);
    } else if (event.key === "Escape") {
      event.stopPropagation();
      this.closedAt = this.snapshot.prompt;
    } else {
      return false;
    }
    event.preventDefault();
    this.requestUpdate();
    return true;
  }

  override render() {
    const { matching, highlighted } = this.view();
    return html`<div class="task-command-frame">
      <div
        class="task-command-list"
        role="listbox"
        aria-label=${message(copy.agentCommands)}
      >
        <div class="task-command-sizer" aria-hidden="true">${this.snapshot.commands.map(
          (command) => html`<span>/${command.name}</span>`,
        )}</div>
        ${repeat(
          matching,
          (command) => command.name,
          (command, index) => html`<div
            class="task-command-option"
            role="option"
            aria-selected=${index === highlighted ? "true" : "false"}
            @click=${() => this.choose(command.name)}
          >
            <span class="task-command-name" dir="ltr">/${command.name}</span>
            <span class="task-command-description" dir="auto">${command.description}</span>
          </div>`,
        )}
      </div>
    </div>`;
  }

  // A popover opens only in the document, and an owner can draw the menu
  // before mounting it; connecting draws again.
  override updated() {
    if (!this.isConnected) {
      return;
    }
    const { matching, open, highlighted } = this.view();
    this.togglePopover(open);
    const command = open ? matching[highlighted] : undefined;
    const text = command
      ? message(copy.highlightedCommand, {
          command: `/${command.name}`,
          position: highlighted + 1,
          count: matching.length,
          description: command.description,
        })
      : "";
    if (text !== this.announced) {
      this.announced = text;
      this.dispatchEvent(
        new CustomEvent<CommandAnnouncement>("caffold:task-command-announce", {
          detail: { text },
        }),
      );
    }
    if (command) {
      this.shadowRoot
        ?.querySelectorAll(".task-command-option")
        [highlighted]?.scrollIntoView({ block: "nearest" });
    }
  }

  // A command is recognized only at the very start of a prompt, so the menu
  // offers names while the prompt is `/` and the start of one, and steps aside
  // at the first space: names that start with what is typed first, then names
  // that hold it, each in the agent's order.
  private view() {
    const { commands, prompt, active } = this.snapshot;
    const typed = /^\/(\S*)$/.exec(prompt)?.[1]?.toLowerCase();
    const matching =
      typed === undefined
        ? []
        : [
            ...commands.filter((command) => command.name.startsWith(typed)),
            ...commands.filter(
              (command) =>
                !command.name.startsWith(typed) && command.name.includes(typed),
            ),
          ];
    const open = active && matching.length > 0 && this.closedAt !== prompt;
    const highlighted =
      this.highlight.prompt === prompt
        ? Math.min(this.highlight.index, matching.length - 1)
        : 0;
    return { matching, open, highlighted };
  }

  private choose(name: string) {
    this.dispatchEvent(
      new CustomEvent<CommandChoice>("caffold:task-command-choose", {
        detail: { name },
      }),
    );
  }
}

function keepPromptFocus(event: MouseEvent) {
  event.preventDefault();
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-command-menu": CaffoldTaskCommandMenu;
  }

  interface HTMLElementEventMap {
    "caffold:task-command-choose": CustomEvent<CommandChoice>;
    "caffold:task-command-announce": CustomEvent<CommandAnnouncement>;
  }
}
