import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { mergeActionHintScopes } from "#app/action-hints.js";
import { type TaskEvent, taskImageUrl } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { mergeScrollSurfaceScopes, ScrollSurfaces } from "#app/scroll-scope.js";
import { fileNameFromPath } from "#components/dom.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { runStatus } from "../runs.js";
import { copy } from "./tool-call-dialog.locale.js";
import "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import {
  dedupeCanonicalEvents,
  eventIdentityKey,
} from "#app/pages/(task-workspace)/task-events.js";
import {
  formatDate,
  formatDuration,
  formatStatus,
  taskEventObservedMs,
} from "#app/pages/(task-workspace)/task-format.js";
import "./code-block.js";
import type { CaffoldCodeBlock } from "./code-block.js";
import "./message-attachments.js";
import type { CaffoldMessageAttachments } from "./message-attachments.js";

import styles from "./tool-call-dialog.css.js";

/**
 * A tool call a Task's agent made, with what it was given and what came back,
 * over the Task screen. The dialog follows the same call while it is open, so
 * a result that arrives while it is being read appears in place. It belongs to
 * one Task and closes when another Task opens.
 *
 * A call that looked at an image file also shows the file as it is when the
 * dialog opens, which may no longer be what the agent saw.
 */
@customElement("caffold-tool-call-dialog")
export class CaffoldToolCallDialog extends CaffoldElement {
  @property({ attribute: false })
  accessor taskId = "";
  @state()
  private accessor toolCall: TaskEvent | null = null;
  // Counts the times a call was opened, so each opening, of the same call
  // too, draws fresh code blocks while following the open call keeps them.
  @state()
  private accessor openings = 0;

  static override styles = styles;

  private readonly surfaces = new ScrollSurfaces(this);
  private readonly content = new DrawnRef<CaffoldContentDialog>(this);
  private readonly body = new DrawnRef<HTMLDivElement>(this);
  private readonly codeBlocks = new DrawnRefs<CaffoldCodeBlock>(this);
  private readonly image = new DrawnRef<CaffoldMessageAttachments>(this);

  openToolCall(event: TaskEvent, opener: HTMLButtonElement) {
    this.toolCall = event;
    this.openings += 1;
    this.performUpdate();
    this.content.value?.show({ opener });

    // A new call starts at its top and its first column.
    const body = this.body.value;
    for (const scrollport of body
      ? [body, ...body.querySelectorAll("pre")]
      : []) {
      scrollport.scrollTop = 0;
      scrollport.scrollLeft = 0;
    }
  }

  // The newest report of the open call, from the events the conversation was
  // just given. A call no longer among them keeps what was last shown.
  follow(events: TaskEvent[]) {
    const open = this.toolCall;
    if (!open || !this.content.value?.open) {
      return;
    }
    const key = eventIdentityKey(open);
    const next = dedupeCanonicalEvents(events).find(
      (event) => event.type === "tool_call" && eventIdentityKey(event) === key,
    );
    if (next && next !== open) {
      this.toolCall = next;
    }
  }

  // Leaving the Task does not return focus to a conversation that is no
  // longer the one in front of the user.
  dismiss() {
    this.content.value?.close(undefined, { focusOpener: false });
  }

  keyboardNavigationContexts() {
    return (
      this.content.value?.keyboardNavigationContexts({
        actionHints: (pull) =>
          mergeActionHintScopes(
            ...this.shownCodeBlocks().map(({ key, block }) =>
              block.actionHintScope({
                ...pull,
                scopeId: `${pull.scopeId}:${key}`,
              }),
            ),
            this.image.value?.actionHintScope({
              ...pull,
              scopeId: `${pull.scopeId}:image`,
            }),
          ),
        scroll: (pull) =>
          mergeScrollSurfaceScopes(
            this.surfaces.scope(pull),
            ...this.shownCodeBlocks().map(({ key, label, block }) =>
              block.scrollSurfaceScope({
                ...pull,
                scopeId: `${pull.scopeId}:${key}`,
                label,
                clipRoots: [
                  ...(this.body.value ? [this.body.value] : []),
                  ...(pull.clipRoots ?? []),
                ],
              }),
            ),
          ),
      }) ?? []
    );
  }

  override render() {
    const payload = this.toolCall?.payload ?? {};
    const status = runStatus(this.toolCall);
    const statusLabel = STATUS_LABELS[status] ?? formatStatus(status);
    const server = `${payload.server ?? ""}`.trim();
    const durationMs = payload.durationMs;
    const observedMs = taskEventObservedMs(this.toolCall);
    const result = payload.result ?? [];
    const imagePath = payload.imagePath;
    const clipRoots = () => [this.body.value];

    return html`<caffold-content-dialog
      ${drawn(this.content)}
      .heading=${message(copy.toolCallDetails)}
      .subheading=${this.toolCall ? statusLabel : ""}
      .closeLabel=${message(copy.closeToolCallDetails)}
      .keyboardId=${
        this.taskId
          ? `task-tool-call:${encodeURIComponent(this.taskId)}`
          : "task-tool-call"
      }
      data-tool-call-status=${this.toolCall ? status : nothing}
    >
        <div
          ${drawn(this.body)}
          ${this.surfaces.surface({
            id: "body",
            label: () => message(copy.toolCallDetails),
            clipRoots,
          })}
          class="task-tool-call-dialog-body"
          data-tool-call-dialog-body
        >${
          this.toolCall
            ? html`<dl class="task-tool-call-dialog-details">
                  <div>
                    <dt>${message(copy.tool)}</dt>
                    <dd><code>${`${payload.name ?? ""}`.trim() || message(copy.toolCall)}</code></dd>
                  </div>
                  ${
                    server
                      ? html`<div>
                        <dt>${message(copy.server)}</dt>
                        <dd><code>${server}</code></dd>
                      </div>`
                      : nothing
                  }
                  <div><dt>${message(copy.status)}</dt><dd>${statusLabel}</dd></div>
                  ${
                    typeof durationMs === "number" &&
                    Number.isFinite(durationMs)
                      ? html`<div>
                        <dt>${message(copy.duration)}</dt>
                        <dd>${formatDuration(durationMs)}</dd>
                      </div>`
                      : nothing
                  }
                  ${
                    observedMs !== null
                      ? html`<div>
                        <dt>${message(copy.timelineTime)}</dt>
                        <dd><time>${formatDate(observedMs)}</time></dd>
                      </div>`
                      : nothing
                  }
                </dl>
                ${keyed(
                  this.openings,
                  html`<section
                  class="task-tool-call-dialog-section"
                  data-tool-call-dialog-section="input"
                  aria-labelledby="task-tool-call-input-title"
                >
                  <h3 id="task-tool-call-input-title">${message(copy.input)}</h3>
                  ${
                    payload.input === undefined || payload.input === null
                      ? html`<pre
                          ${this.surfaces.surface({
                            id: "input",
                            label: () => message(copy.toolCallInput),
                            axes: ["horizontal"],
                            clipRoots,
                          })}
                        >${message(copy.noInput)}</pre>`
                      : html`<caffold-code-block
                          ${drawn(this.codeBlocks.of("input"))}
                          .label=${"JSON"}
                          .text=${asJson(payload.input)}
                          .complete=${status !== "inProgress"}
                        ></caffold-code-block>`
                  }
                </section>
                <section
                  class="task-tool-call-dialog-section"
                  data-tool-call-dialog-section="result"
                  aria-labelledby="task-tool-call-result-title"
                >
                  <h3 id="task-tool-call-result-title">${message(copy.result)}</h3>
                  ${
                    result.length
                      ? result.map((part, index) =>
                          part.type === "binary"
                            ? html`<pre
                                ${this.surfaces.surface({
                                  id: `result:${index}`,
                                  label: () =>
                                    message(copy.toolCallResultNumber, {
                                      number: index + 1,
                                    }),
                                  axes: ["horizontal"],
                                  clipRoots,
                                })}
                                data-tool-call-result-part="binary"
                              >${
                                part.mediaType
                                  ? message(copy.mediaTypeNotShown, {
                                      mediaType: part.mediaType,
                                    })
                                  : message(copy.binaryContentNotShown)
                              }</pre>`
                            : html`<caffold-code-block
                                ${drawn(this.codeBlocks.of(`result:${index}`))}
                                data-tool-call-result-part=${part.type}
                                .label=${part.type === "json" ? "JSON" : message(copy.plainText)}
                                .text=${
                                  part.type === "json"
                                    ? asJson(part.value)
                                    : part.text
                                }
                                .complete=${status !== "inProgress"}
                              ></caffold-code-block>`,
                        )
                      : html`<pre data-tool-call-result-part="none">${
                          status === "inProgress"
                            ? message(copy.noResultYet)
                            : message(copy.noResult)
                        }</pre>`
                  }
                </section>
                ${
                  imagePath
                    ? html`<section
                        class="task-tool-call-dialog-section"
                        data-tool-call-dialog-section="image"
                        aria-labelledby="task-tool-call-image-title"
                      >
                        <h3 id="task-tool-call-image-title">${message(copy.currentImage)}</h3>
                        <caffold-message-attachments
                          ${drawn(this.image)}
                          .attachments=${[
                            {
                              src: taskImageUrl(imagePath),
                              name: fileNameFromPath(imagePath),
                            },
                          ]}
                        ></caffold-message-attachments>
                      </section>`
                    : nothing
                }`,
                )}`
            : nothing
        }</div>
    </caffold-content-dialog>`;
  }

  // The code blocks the open call shows, each with the name its scroll
  // surface goes by.
  private shownCodeBlocks() {
    const result = this.toolCall?.payload?.result ?? [];
    return [
      { key: "input", label: message(copy.toolCallInput) },
      ...result.map((_, index) => ({
        key: `result:${index}`,
        label: message(copy.toolCallResultNumber, { number: index + 1 }),
      })),
    ].flatMap(({ key, label }) => {
      const block = this.codeBlocks.get(key);
      return block?.isConnected ? [{ key, label, block }] : [];
    });
  }
}

const STATUS_LABELS: Record<string, string> = {
  get completed() {
    return message(copy.completed);
  },
  get failed() {
    return message(copy.failed);
  },
  get declined() {
    return message(copy.declined);
  },
  get inProgress() {
    return message(copy.inProgress);
  },
};

function asJson(value: unknown) {
  return JSON.stringify(value, null, 2) ?? `${value}`;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-tool-call-dialog": CaffoldToolCallDialog;
  }
}
