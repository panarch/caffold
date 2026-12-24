import { html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { mergeActionHintScopes } from "#app/action-hints.js";
import type { TaskEvent } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { mergeScrollSurfaceScopes, ScrollSurfaces } from "#app/scroll-scope.js";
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
import "./tool-call-dialog/components/tool-call-piece.js";
import type {
  CaffoldToolCallPiece,
  ToolCallPiece,
} from "./tool-call-dialog/components/tool-call-piece.js";

import styles from "./tool-call-dialog.css.js";

interface ToolCallSection {
  name: "input" | "result" | "image";
  title: string;
  // `label` is what the box's scroll surface goes by.
  boxes: Array<{ key: string; label: string; piece: ToolCallPiece }>;
}

/**
 * A tool call a Task's agent made, with what it was given and what came back,
 * over the Task screen. The dialog follows the same call while it is open, so
 * a result that arrives while it is being read appears in place. It belongs to
 * one Task and closes when another Task opens.
 *
 * A call that looked at an image file also shows the file as it is when the
 * dialog opens, which may no longer be what the agent saw. It stands in for a
 * result that is empty or only a picture.
 */
@customElement("caffold-tool-call-dialog")
export class CaffoldToolCallDialog extends CaffoldElement {
  @property({ attribute: false })
  accessor taskId = "";
  @state()
  private accessor toolCall: TaskEvent | null = null;
  // Counts the times a call was opened, so each opening, of the same call
  // too, draws fresh boxes while following the open call keeps them.
  @state()
  private accessor openings = 0;

  static override styles = styles;

  private readonly surfaces = new ScrollSurfaces(this);
  private readonly content = new DrawnRef<CaffoldContentDialog>(this);
  private readonly body = new DrawnRef<HTMLDivElement>(this);
  private readonly pieces = new DrawnRefs<CaffoldToolCallPiece>(this);

  openToolCall(event: TaskEvent, opener: HTMLButtonElement) {
    this.toolCall = event;
    this.openings += 1;
    this.performUpdate();
    this.content.value?.show({ opener });

    // A new call starts at its top; its boxes are new ones.
    const body = this.body.value;
    if (body) {
      body.scrollTop = 0;
      body.scrollLeft = 0;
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
    const content = this.content.value;
    const body = this.body.value;
    if (!content || !body) {
      return [];
    }

    const boxes = () => this.sections().flatMap((section) => section.boxes);

    return content.keyboardNavigationContexts({
      actionHints: (pull) =>
        mergeActionHintScopes(
          ...boxes().map(({ key }) =>
            this.pieces.get(key)?.actionHintScope({
              ...pull,
              scopeId: `${pull.scopeId}:${key}`,
            }),
          ),
        ),

      scroll: (pull) =>
        mergeScrollSurfaceScopes(
          this.surfaces.scope(pull),
          ...boxes().map(({ key, label }) =>
            this.pieces.get(key)?.scrollSurfaceScope({
              ...pull,
              scopeId: `${pull.scopeId}:${key}`,
              label,
              clipRoots: [body, ...(pull.clipRoots ?? [])],
            }),
          ),
        ),
    });
  }

  override render() {
    const call = this.toolCall;
    if (!call) {
      return nothing;
    }

    const status = runStatus(call);
    const statusLabel = STATUS_LABELS[status] ?? formatStatus(status);

    const payload = call.payload ?? {};
    const name = `${payload.name ?? ""}`.trim() || message(copy.toolCall);
    const server = `${payload.server ?? ""}`.trim();
    const durationMs = payload.durationMs;
    const observedMs = taskEventObservedMs(call);

    const details: Array<{ term: string; value: string | TemplateResult }> = [];

    details.push({
      term: message(copy.tool),
      value: html`<code>${name}</code>`,
    });

    if (server) {
      details.push({
        term: message(copy.server),
        value: html`<code>${server}</code>`,
      });
    }

    details.push({ term: message(copy.status), value: statusLabel });

    if (typeof durationMs === "number" && Number.isFinite(durationMs)) {
      details.push({
        term: message(copy.duration),
        value: formatDuration(durationMs),
      });
    }

    if (observedMs !== null) {
      details.push({
        term: message(copy.timelineTime),
        value: html`<time>${formatDate(observedMs)}</time>`,
      });
    }

    return html`<caffold-content-dialog
      ${drawn(this.content)}
      .heading=${message(copy.toolCallDetails)}
      .subheading=${statusLabel}
      .closeLabel=${message(copy.closeToolCallDetails)}
      .keyboardId=${`task-tool-call:${encodeURIComponent(this.taskId)}`}
      data-tool-call-status=${status}
    >
      <div
        ${drawn(this.body)}
        ${this.surfaces.surface({
          id: "body",
          label: () => message(copy.toolCallDetails),
          clipRoots: () => [this.body.value],
        })}
        class="task-tool-call-dialog-body"
        data-tool-call-dialog-body
      >${keyed(
        this.openings,
        html`
          <dl class="task-tool-call-dialog-details">
            ${details.map(
              ({ term, value }) =>
                html`<div><dt>${term}</dt><dd>${value}</dd></div>`,
            )}
          </dl>

          ${this.sections().map(
            ({ name, title, boxes }) => html`
              <section
                class="task-tool-call-dialog-section"
                data-tool-call-dialog-section=${name}
                aria-labelledby=${`task-tool-call-${name}-title`}
              >
                <h3 id=${`task-tool-call-${name}-title`}>${title}</h3>
                ${boxes.map(
                  ({ key, piece }) => html`
                    <caffold-tool-call-piece
                      ${drawn(this.pieces.of(key))}
                      .piece=${piece}
                      .complete=${status !== "inProgress"}
                    ></caffold-tool-call-piece>
                  `,
                )}
              </section>
            `,
          )}
        `,
      )}</div>
    </caffold-content-dialog>`;
  }

  // The sections the open call has, in order, with the boxes each one holds.
  private sections() {
    const payload = this.toolCall?.payload ?? {};
    const sections: ToolCallSection[] = [];

    let input: ToolCallPiece;
    if (payload.input === undefined || payload.input === null) {
      input = { type: "none", note: message(copy.noInput) };
    } else {
      input = { type: "json", value: payload.input };
    }

    sections.push({
      name: "input",
      title: message(copy.input),
      boxes: [
        { key: "input", label: message(copy.toolCallInput), piece: input },
      ],
    });

    const imagePath = payload.imagePath;
    const returned = payload.result ?? [];
    const [first] = returned;
    const onlyPicture =
      returned.length === 1 &&
      first.type === "binary" &&
      first.mediaType?.startsWith("image/");

    let result: ToolCallPiece[];
    if (imagePath && (returned.length === 0 || onlyPicture)) {
      result = [];
    } else if (returned.length > 0) {
      result = returned;
    } else if (runStatus(this.toolCall) === "inProgress") {
      result = [{ type: "none", note: message(copy.noResultYet) }];
    } else {
      result = [{ type: "none", note: message(copy.noResult) }];
    }

    if (result.length > 0) {
      sections.push({
        name: "result",
        title: message(copy.result),
        boxes: result.map((piece, index) => ({
          key: `result:${index}`,
          label: message(copy.toolCallResultNumber, { number: index + 1 }),
          piece,
        })),
      });
    }

    if (imagePath) {
      const title = message(copy.currentImage);
      sections.push({
        name: "image",
        title,
        boxes: [
          {
            key: "image",
            label: title,
            piece: { type: "image", path: imagePath },
          },
        ],
      });
    }

    return sections;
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

declare global {
  interface HTMLElementTagNameMap {
    "caffold-tool-call-dialog": CaffoldToolCallDialog;
  }
}
