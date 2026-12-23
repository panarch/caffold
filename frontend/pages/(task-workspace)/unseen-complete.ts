import { html } from "lit";
import { message } from "#app/localization.js";
import { copy } from "./unseen-complete.locale.js";

const ATTENTION_PHASE_COUNT = 8;
const ATTENTION_PHASE_INTERVAL_MS = 300;

// A Task or Bot that finished unseen marks its row or folded group.
// The owner positions the mark with `placement` and applies
// `component-styles/unseen-complete.css` to draw it.
export function unseenCompleteMark(taskId: string, placement: string) {
  return html`<span
    class="${placement} task-unseen-complete"
    title=${message(copy.completedNotViewed)}
    aria-label=${message(copy.completedNotViewed)}
    style="--task-unseen-attention-delay: ${attentionDelayMs(taskId)}ms"
  ></span>`;
}

// Marks blink out of step, each at a phase its thread id picks.
function attentionDelayMs(taskId: string) {
  let checksum = 0;
  for (const [index, character] of [...taskId].entries()) {
    checksum += (character.codePointAt(0) ?? 0) * (index + 1);
  }
  const phase = checksum % ATTENTION_PHASE_COUNT;
  return 0 - phase * ATTENTION_PHASE_INTERVAL_MS;
}
