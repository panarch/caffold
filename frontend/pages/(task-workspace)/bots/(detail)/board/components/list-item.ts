import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import type {
  ActiveBot,
  BoardIssue,
  BotBoard,
  BotScheduleList,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";
import type { Box } from "../geometry.js";
import { botName, labelColors } from "../presentation.js";
import "./task-state.js";

import labelStyle from "../component-styles/labels.css.js";
import styles from "./list-item.css.js";

export interface ListItemGeometry {
  title: Box;
  lineHeight: number;
  rtl: boolean;
  labels: (Box & { color: string })[];
  connections: Box[];
}

// The button stays with the surface that opens the issue and restores focus.
@customElement("caffold-board-list-item")
export class CaffoldBoardListItem extends CaffoldElement {
  static override styles = [scopedStyle(labelStyle, ".badge"), styles];

  @property({ attribute: false }) accessor issue!: BoardIssue;
  @property({ attribute: false }) accessor board!: BotBoard;
  @property({ attribute: false }) accessor bots!: ActiveBot[];
  @property({ attribute: false })
  accessor schedules!: BotScheduleList["schedules"];

  override render() {
    const { issue, board } = this;
    const labels = board.labels.filter((label) =>
      issue.labelIds.includes(label.labelId),
    );
    const bot = this.bots.find((bot) => bot.botId === issue.botId);
    const task = board.tasks.find((task) => task.taskId === issue.taskId);
    const schedules = this.schedules.filter((s) => s.issueId === issue.issueId);

    return html`
      <strong><bdi>${issue.title}</bdi></strong>
      ${
        labels.length
          ? html`
            <span class="tags">
              ${labels.map(
                (label) => html`
                  <span
                    class="badge"
                    data-color=${label.color}
                    style=${labelColors(label.color)}
                  ><bdi>${label.name}</bdi></span>
                `,
              )}
            </span>
          `
          : nothing
      }
      ${
        bot
          ? html`
            <span class="connection">
              ${inlineIcon("Bot", "", "small")}
              <bdi>${botName(bot)}</bdi>
              <caffold-board-task-state .task=${bot}></caffold-board-task-state>
            </span>
          `
          : nothing
      }
      ${
        task
          ? html`
            <span class="connection">
              ${inlineIcon("ListTodo", "", "small")}
              <bdi>${task.title}</bdi>
              <caffold-board-task-state .task=${task}></caffold-board-task-state>
            </span>
          `
          : nothing
      }
      ${schedules.map(
        (schedule) => html`
          <span class="connection schedule">
            ${inlineIcon("CalendarClock", "", "small")}
            <bdi>${schedule.name}</bdi>
          </span>
        `,
      )}
    `;
  }

  // The positioned host keeps each offset local and independent of board zoom.
  measure(): ListItemGeometry | undefined {
    const title = this.renderRoot.querySelector("strong");
    if (!title) return;

    const style = getComputedStyle(title);
    return {
      title: bounds(title),
      lineHeight: Number.parseFloat(style.lineHeight),
      rtl: style.direction === "rtl",
      labels: Array.from(
        this.renderRoot.querySelectorAll<HTMLElement>(".badge"),
        (el) => ({
          ...bounds(el),
          color: el.dataset.color ?? "gray",
        }),
      ),
      connections: Array.from(
        this.renderRoot.querySelectorAll<HTMLElement>(".connection"),
        bounds,
      ),
    };
  }
}

function bounds(el: HTMLElement): Box {
  return {
    x: el.offsetLeft,
    y: el.offsetTop,
    width: el.offsetWidth,
    height: el.offsetHeight,
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-board-list-item": CaffoldBoardListItem;
  }
}
