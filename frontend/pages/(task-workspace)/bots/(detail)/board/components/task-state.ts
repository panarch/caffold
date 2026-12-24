import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { ActiveBot, BoardTask } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import "#app/pages/(task-workspace)/components/(conversation)/conversation-status-chip.js";
import { taskStatusView } from "#app/pages/(task-workspace)/runtime-state.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./task-state.locale.js";

import styles from "./task-state.css.js";

@customElement("caffold-board-task-state")
export class CaffoldBoardTaskState extends CaffoldElement {
  static override styles = styles;

  @property({ attribute: false }) accessor task!: BoardTask | ActiveBot;

  override render() {
    const { task } = this;

    if ("archived" in task && task.archived) {
      return inlineIcon("Archive", message(copy.archived), "small");
    }

    if ("recovery" in task && task.recovery) {
      return inlineIcon("TriangleAlert", message(copy.recovery), "small");
    }

    if (taskStatusView(task)) {
      return html`
        <caffold-conversation-status-chip
          .task=${task}
          staggered
        ></caffold-conversation-status-chip>
      `;
    }

    if (task.unseen) {
      const label = message(copy.unseen);
      return html`
        <span class="unseen" role="img" title=${label} aria-label=${label}></span>
      `;
    }

    return nothing;
  }
}
