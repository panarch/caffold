import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { CommandPrompt } from "./command-menu.js";

import styles from "./command-hint.css.js";

/**
 * What a command the prompt names in full takes after its name, as the agent
 * describes it, while the person types those arguments.
 *
 * Its owner places it so the hint starts where the prompt's text does; the
 * hint hides itself while there is none.
 */
@customElement("caffold-task-command-hint")
export class CaffoldTaskCommandHint extends CaffoldElement {
  static override styles = [styles];

  private snapshot: CommandPrompt = { commands: [], prompt: "", active: false };

  setPrompt(snapshot: CommandPrompt) {
    const current = this.snapshot;
    if (
      snapshot.commands === current.commands &&
      snapshot.prompt === current.prompt &&
      snapshot.active === current.active
    ) {
      return;
    }
    this.snapshot = snapshot;
    this.requestUpdate();
  }

  override render() {
    const hinted = this.hinted();
    return hinted
      ? html`/${hinted.name} <span class="task-command-hint-arguments">${hinted.argumentHint}</span>`
      : nothing;
  }

  override updated() {
    const hidden = !this.hinted();
    if (this.hidden !== hidden) {
      this.hidden = hidden;
    }
  }

  private hinted() {
    const { commands, prompt, active } = this.snapshot;
    const named = /^\/(\S+) /.exec(prompt)?.[1];
    return active
      ? commands.find(
          (command) => command.name === named && command.argumentHint,
        )
      : undefined;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-command-hint": CaffoldTaskCommandHint;
  }
}
