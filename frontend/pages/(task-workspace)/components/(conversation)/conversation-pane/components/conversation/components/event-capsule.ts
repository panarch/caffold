import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { TaskEvent } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  contextCompactionLabel,
  formatDate,
  taskEventObservedMs,
  waitLabel,
} from "#app/pages/(task-workspace)/task-format.js";

import styles from "./event-capsule.css.js";

// An event with nothing to show but that it happened, as one centered line.
// A running turn's conversation and a finished turn's work details both draw
// it, so it reads the same before and after the turn folds.
@customElement("caffold-event-capsule")
export class CaffoldEventCapsule extends CaffoldElement {
  @property({ attribute: false })
  accessor event: TaskEvent | null = null;

  static override styles = styles;

  override render() {
    const { event } = this;
    if (!event) return nothing;
    const observedMs = taskEventObservedMs(event);
    return html`
      <span class="task-event-capsule" data-tone=${tone(event)}>${text(event)}</span>
      ${observedMs === null ? nothing : html`<time>${formatDate(observedMs)}</time>`}
    `;
  }
}

function text(event: TaskEvent) {
  return (
    (event.type === "context_compaction" &&
      contextCompactionLabel(event.payload?.status)) ||
    (event.type === "wait" && waitLabel(event.payload ?? {})) ||
    event.summary
  );
}

function tone(event: TaskEvent) {
  if (
    event.type === "task_failed" ||
    event.type === "turn_interrupted" ||
    (event.type === "context_compaction" && event.payload?.status === "failed")
  ) {
    return "danger";
  }
  if (event.type === "approval_requested") {
    return "warning";
  }
  return "muted";
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-event-capsule": CaffoldEventCapsule;
  }
}
