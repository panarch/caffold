import { html } from "lit";
import { message } from "#app/localization.js";
import { copy } from "./unseen-complete.locale.js";

const ATTENTION_PHASE_COUNT = 8;
const ATTENTION_PHASE_INTERVAL_MS = 300;

// The mark of a Task that finished while nobody looked at it: beside a row's
// title, or on a folded Section's header for the Tasks it hides. `placement`
// is the owner's class for where the mark sits. Its look comes from the shared
// `component-styles/unseen-complete.css`.
export function unseenCompleteMark(threadId: string, placement: string) {
  return html`<span
    class="${placement} task-unseen-complete"
    title=${message(copy.completedNotViewed)}
    aria-label=${message(copy.completedNotViewed)}
    style="--task-unseen-attention-delay: ${attentionDelayMs(threadId)}ms"
  ></span>`;
}

// Marks blink out of step, each at a phase its thread id picks.
function attentionDelayMs(threadId: string) {
  let checksum = 0;
  for (const [index, character] of [...threadId].entries()) {
    checksum += (character.codePointAt(0) ?? 0) * (index + 1);
  }
  const phase = checksum % ATTENTION_PHASE_COUNT;
  return 0 - phase * ATTENTION_PHASE_INTERVAL_MS;
}
