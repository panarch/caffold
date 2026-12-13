import { html } from "lit";
import { message } from "#app/localization.js";
import { closestAcrossShadowRoots } from "#app/shadow-roots.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./picker-popover.locale.js";

export const LOADING_SLOT = html`<span
  class="task-picker-spinner"
  aria-hidden="true"
></span>`;

let sequence = 0;

export function pickerPopoverId(kind: "model" | "permission") {
  return `caffold-task-${kind}-options-${++sequence}`;
}

export function constrainPickerPopover(
  popover: HTMLElement,
  button: HTMLButtonElement | undefined,
  placement: "above" | "below",
) {
  popover.style.maxHeight = "";
  if (
    placement !== "above" ||
    window.matchMedia("(max-width: 899px)").matches
  ) {
    return;
  }
  const boundary = closestAcrossShadowRoots(
    popover,
    ".task-conversation-pane, dialog, .tasks-detail-pane",
  );
  if (!button || !boundary) {
    return;
  }
  const buttonBox = button.getBoundingClientRect();
  const boundaryBox = boundary.getBoundingClientRect();
  const available = Math.floor(buttonBox.top - boundaryBox.top - 16);
  if (available > 0) {
    popover.style.maxHeight = `min(608px, ${available}px)`;
  }
}

export function hidePopover(popover: EventTarget | null | undefined) {
  if (popover instanceof HTMLElement && popover.matches(":popover-open")) {
    popover.hidePopover();
  }
}

export function buttonClasses(base: string, states: Record<string, boolean>) {
  return [
    base,
    ...Object.entries(states).flatMap(([name, on]) => (on ? [name] : [])),
  ].join(" ");
}

export function selectedCheck() {
  return inlineIcon("Check", message(copy.selected), "task-option-check");
}

// What an option says, the check on the chosen one included.
export function optionLabel(text: string, selected: boolean) {
  return selected ? message(copy.textSelected, { text }) : text;
}
