import type { ActiveBot, BotBoard } from "#app/api.js";
import { message } from "#app/localization.js";
import { copy } from "./presentation.locale.js";

export function boxColor(color: string) {
  const key = /^[a-z]+$/.test(color) ? color : "gray";
  return `--box-color:var(--board-label-${key}-fg, var(--muted))`;
}

export function labelColors(color: string) {
  const key = /^[a-z]+$/.test(color) ? color : "gray";
  return `--label-fg:var(--board-label-${key}-fg);--label-bg:var(--board-label-${key}-bg)`;
}

export function openIssueCount(count: number) {
  return message(copy.count, { count });
}

export function botName(bot: ActiveBot) {
  return bot.title || message(copy.newBot);
}

export function members(board: BotBoard, listId: string) {
  return board.issues
    .filter((i) => i.listId === listId)
    .sort((a, b) => (a.listPosition ?? 0) - (b.listPosition ?? 0));
}

export function emptyListMessage() {
  return message(copy.emptyList);
}
