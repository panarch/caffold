import { html, nothing } from "lit";
import type { BoardLabel, BoardTask } from "#app/api.js";
import { message } from "#app/localization.js";
import "#app/pages/(task-workspace)/components/(conversation)/conversation-status-chip.js";
import { taskStatusView } from "#app/pages/(task-workspace)/runtime-state.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./presentation.locale.js";
export function boxColor(color: string) {
  const key = /^[a-z]+$/.test(color) ? color : "gray";
  return `--box-color:var(--board-label-${key}-fg, var(--muted))`;
}

export function badge(label: BoardLabel) {
  const key = /^[a-z]+$/.test(label.color) ? label.color : "gray";
  const style = `--label-fg:var(--board-label-${key}-fg);--label-bg:var(--board-label-${key}-bg)`;
  return html`<span class="badge" data-color=${key} style=${style}><bdi>${label.name}</bdi></span>`;
}

export function taskState(task: BoardTask) {
  if (task.archived)
    return inlineIcon("Archive", message(copy.archived), "small");
  if (task.recovery)
    return inlineIcon("TriangleAlert", message(copy.recovery), "small");
  if (task.unseen)
    return html`<span class="unseen" role="img" title=${message(copy.unseen)} aria-label=${message(copy.unseen)}></span>`;
  if (taskStatusView(task))
    return html`<caffold-conversation-status-chip .task=${task} staggered></caffold-conversation-status-chip>`;
  return nothing;
}
