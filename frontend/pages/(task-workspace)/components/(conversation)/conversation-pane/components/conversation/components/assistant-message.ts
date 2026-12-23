import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  type ActionHintPull,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { TaskEvent } from "#app/api.js";
import { message } from "#app/localization.js";
import type { ScrollSurfacePull } from "#app/scroll-scope.js";
import "#components/copy-value.js";
import {
  type AssistantMessagePhase,
  assistantMessagePhase,
} from "#app/pages/(task-workspace)/task-events.js";
import {
  formatDate,
  taskEventObservedMs,
} from "#app/pages/(task-workspace)/task-format.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./assistant-message.locale.js";
import "./assistant-message/components/suggested-prompts.js";
import type { CaffoldAssistantMessageSuggestedPrompts } from "./assistant-message/components/suggested-prompts.js";
import "./markdown.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { CaffoldMarkdown } from "./markdown.js";

import styles from "./assistant-message.css.js";

export type { SuggestedPromptIntentDetail } from "./assistant-message/components/suggested-prompts.js";

/**
 * What the agent said, drawn the same way wherever the conversation shows it.
 *
 * A turn in progress lists its messages inline and a finished turn folds them
 * into its work details, but that is a difference in where the message is
 * placed. Owning the card here is what keeps the message from changing shape
 * when its turn ends, and what gives every message the same Copy control
 * beside its time.
 *
 * `phase` is the placing surface's, not the event's: which message answers a
 * turn is decided by the surface placing it, and Claude does not mark one
 * itself.
 */
@customElement("caffold-assistant-message")
export class CaffoldAssistantMessage extends CaffoldElement {
  @property({ attribute: false })
  accessor taskRoot: string | null = null;
  @property({ attribute: false })
  accessor imagesActive = true;
  @property({ attribute: false })
  accessor event: TaskEvent | null = null;
  @property({ attribute: false })
  accessor phase: AssistantMessagePhase | null = null;
  @property({ attribute: false })
  accessor turnCompletedMs: number | null = null;
  @property({ attribute: false })
  accessor controlsDisabled = false;

  static override styles = styles;

  private readonly copyButton = new DrawnRef<CaffoldCopyValue>(this);
  private readonly markdown = new DrawnRef<CaffoldMarkdown>(this);
  private readonly suggestedPrompts =
    new DrawnRef<CaffoldAssistantMessageSuggestedPrompts>(this);

  get presentation() {
    const { event } = this;
    const payload = event?.payload ?? {};
    const observedMs = taskEventObservedMs(event);
    const timeMs =
      observedMs ??
      (Number.isFinite(this.turnCompletedMs) ? this.turnCompletedMs : null);
    return {
      text: `${payload.text ?? ""}`,
      time: timeMs === null ? "" : formatDate(timeMs),
      taskId: event?.taskId ?? "",
      fileLinks: event?.fileLinks ?? [],
      phase: assistantMessagePhase(this.phase ?? payload.phase) ?? "",
      suggestedPrompts: Array.isArray(payload.suggestedPrompts)
        ? payload.suggestedPrompts
        : [],
    };
  }

  override render() {
    const { text, time, taskId, fileLinks, phase, suggestedPrompts } =
      this.presentation;
    return html`
      <div class="task-assistant-message-header">
        <time>${time}</time>
        <caffold-copy-value
          ${drawn(this.copyButton)}
          ?hidden=${!text.trim()}
          .value=${text}
          .label=${message(copy.message)}
        ></caffold-copy-value>
      </div>
      <div class="task-assistant-message-body">
        <caffold-markdown
          .taskRoot=${this.taskRoot}
          .imagesActive=${this.imagesActive}
          ${drawn(this.markdown)}
          task-id=${taskId || nothing}
          ?code-block-controls=${phase === "final"}
          .fileLinks=${fileLinks}
          .markdown=${text}
        ></caffold-markdown>
      </div>
      <caffold-assistant-message-suggested-prompts
        ${drawn(this.suggestedPrompts)}
        .taskId=${taskId}
        .prompts=${suggestedPrompts}
        .disabled=${this.controlsDisabled}
      ></caffold-assistant-message-suggested-prompts>
    `;
  }

  override updated() {
    const { phase } = this.presentation;
    if ((this.dataset.messagePhase ?? "") !== phase) {
      if (phase) {
        this.dataset.messagePhase = phase;
      } else {
        delete this.dataset.messagePhase;
      }
    }
  }

  get markdownLoading() {
    return this.markdown.value?.renderState === "loading";
  }

  actionHintScope({ scopeId = "", clipRoots = [] }: ActionHintPull = {}) {
    const childClipRoots = [this, ...clipRoots];
    return mergeActionHintScopes(
      this.copyButton.value?.actionHintScope({
        scopeId: `${scopeId}:copy-button`,
        clipRoots: childClipRoots,
      }),
      this.markdown.value?.actionHintScope({
        scopeId: `${scopeId}:markdown`,
        clipRoots: childClipRoots,
      }),
      this.suggestedPrompts.value?.actionHintScope({
        scopeId: `${scopeId}:suggested-prompts`,
        clipRoots: childClipRoots,
      }),
    );
  }

  scrollSurfaceScope({ scopeId = "", clipRoots = [] }: ScrollSurfacePull = {}) {
    return this.markdown.value?.scrollSurfaceScope({
      scopeId: `${scopeId}:markdown`,
      clipRoots: [this, ...clipRoots],
    });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-assistant-message": CaffoldAssistantMessage;
  }
}
