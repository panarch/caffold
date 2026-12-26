import { html, nothing, type PropertyValues } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type {
  ConversationFileLink,
  SentByAgent,
  TaskUploadLine,
} from "#app/api.js";
import { message } from "#app/localization.js";
import {
  callInput,
  callTitle,
  event as openCall,
} from "#app/pages/(task-workspace)/voice-chat/model.js";
import type { ScrollSurfacePull } from "#app/scroll-scope.js";
import "#components/copy-value.js";
import {
  PROMPT_SUBMISSION_STATE,
  type PromptSubmissionState,
} from "#app/pages/(task-workspace)/runtime-state.js";
import { formatStatus } from "#app/pages/(task-workspace)/task-format.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./user-message.locale.js";
import "./markdown.js";
import "./message-attachments.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { CaffoldMarkdown } from "./markdown.js";
import type {
  CaffoldMessageAttachments,
  MessageAttachment,
} from "./message-attachments.js";

import styles from "./user-message.css.js";

const { UPLOADING, SENDING, ACCEPTED, OUTCOME_UNKNOWN } =
  PROMPT_SUBMISSION_STATE;

// How far a message's files have gone up: `percent` for the header and a
// fraction per listed file.
export interface UploadProgress {
  percent?: number;
  lines?: number[];
}

export interface AgentMessageIntentDetail {
  type: "agent-message-details";
  sentByAgent: SentByAgent;
  body?: string;
  time: string;
}

/**
 * A prompt, as its writer wrote it.
 *
 * The Composer is a plain textarea, so a person's prompt keeps the characters
 * it was typed with; Markdown is an agent's own formatting. Until the agent's
 * history holds the message, its header says how far it has got. While its
 * files go up, each line of its file list carries that file's progress, drawn
 * over the line so the text sits exactly where it will once sent.
 *
 * A prompt Caffold delivered on an agent's behalf is outlined instead of
 * filled, its text is drawn as the Markdown an agent wrote, and its header says
 * an agent sent it; who sent it is a dialog away.
 *
 * Either kind copies its text as the conversation holds it, from Copy just
 * before its time.
 */
@customElement("caffold-user-message")
export class CaffoldUserMessage extends CaffoldElement {
  @property({ attribute: false })
  accessor taskRoot: string | null = null;
  @property({ attribute: false })
  accessor imagesActive = true;
  @property({ attribute: false })
  accessor text = "";
  @property({ attribute: false })
  accessor attachments: MessageAttachment[] = [];
  // `null` once the agent's history holds the message.
  @property({ attribute: false })
  accessor deliveryState: PromptSubmissionState | null = null;
  @property({ attribute: false })
  accessor time = "";
  @property({ attribute: false })
  accessor uploadLines: TaskUploadLine[] = [];
  @property({ attribute: false })
  accessor uploadProgress: UploadProgress | null = null;
  @property({ attribute: false })
  accessor sentByAgent: SentByAgent | null = null;
  @property({ attribute: false })
  accessor taskId = "";
  @property({ attribute: false })
  accessor fileLinks: ConversationFileLink[] = [];

  static override styles = styles;

  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this],
  });
  private readonly copyButton = new DrawnRef<CaffoldCopyValue>(this);
  private readonly attachmentList = new DrawnRef<CaffoldMessageAttachments>(
    this,
  );
  private readonly markdown = new DrawnRef<CaffoldMarkdown>(this);

  override render() {
    const { fromLabel, body } = this.messageContent();
    return html`
      <div class="task-user-message-header">
        <span class="task-user-message-delivery">${deliveryLabel(
          this.deliveryState,
          this.uploadProgress,
        )}</span>
        ${
          fromLabel !== null
            ? html`<button
                ${this.hints.button({
                  id: "sent-by-agent",
                  label: fromLabel,
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="button"
                class="task-user-message-sent-by-agent"
                aria-haspopup="dialog"
                @click=${this.requestAgentMessage}
              >${fromLabel}</button>`
            : nothing
        }
        <caffold-copy-value
          ${drawn(this.copyButton)}
          ?hidden=${!this.text}
          .value=${this.text}
          .label=${message(copy.message)}
        ></caffold-copy-value>
        <time>${this.time}</time>
      </div>
      <caffold-message-attachments
        ${drawn(this.attachmentList)}
        align-end
        ?hidden=${!this.attachments.length}
        .attachments=${this.attachments}
      ></caffold-message-attachments>
      <div class="task-user-message-content" ?hidden=${!this.text}>
        ${body}
      </div>
    `;
  }

  private messageContent() {
    const sender = this.sentByAgent;
    if (!sender) {
      const lines = this.deliveryState === UPLOADING ? this.uploadLines : [];
      return {
        fromLabel: null,
        body: html`<div class="task-user-message-text" dir="auto">${messageText(
          this.text,
          lines,
          this.uploadProgress,
        )}</div>`,
      };
    }

    switch (sender.type) {
      case "voice-call": {
        const label = callInput(sender.kind);
        const linked =
          sender.kind === "prepare" ||
          sender.kind === "cancel" ||
          sender.kind === "end";
        const body = linked
          ? html`
              <button
                class="call-link"
                type="button"
                ${this.hints.button({
                  id: "call",
                  label,
                  action: ACTION_HINT_ACTION.DIALOG_BUTTON,
                })}
                @click=${(e: Event) => openCall(this, "detail", sender.callId, e.currentTarget)}
              >${label}</button>
            `
          : html`${label}`;
        return { fromLabel: callTitle(), body };
      }
      case "schedule-prompt":
        return {
          fromLabel: message(copy.scheduledRequest),
          body: html`<bdi>${sender.name}</bdi>`,
        };
      case "task-turn-event": {
        const title = sender.title || sender.taskId;
        const outcome = message(
          sender.kind === "completed" ? copy.turnCompleted : copy.turnFailed,
        );
        return {
          fromLabel: message(copy.taskEvent),
          body: html`<a
            ${this.hints.link({
              id: "subscribed-task",
              label: title,
              action: ACTION_HINT_ACTION.LINK_OPEN,
            })}
            href=${sender.taskPath}
          ><bdi>${title}</bdi></a>
          · ${outcome}`,
        };
      }
      case "browser-secret-result":
        return {
          fromLabel: message(copy.resultTitle),
          body: this.markdownContent(message(copy[sender.status])),
        };
      default:
        return {
          fromLabel: message(copy.sentByAgent),
          body: this.markdownContent(this.text),
        };
    }
  }

  private markdownContent(text: string) {
    return html`<caffold-markdown
      .taskRoot=${this.taskRoot}
      .imagesActive=${this.imagesActive}
      ${drawn(this.markdown)}
      task-id=${this.taskId || nothing}
      code-block-controls
      .fileLinks=${this.fileLinks}
      .markdown=${text}
    ></caffold-markdown>`;
  }

  override updated(changed: PropertyValues<this>) {
    if (changed.has("deliveryState")) {
      if (this.deliveryState) {
        this.dataset.deliveryState = this.deliveryState;
      } else {
        delete this.dataset.deliveryState;
      }
    }
    if (changed.has("sentByAgent")) {
      this.toggleAttribute("data-sent-by-agent", Boolean(this.sentByAgent));
    }
  }

  actionHintScope(pull: ActionHintPull = {}) {
    const { scopeId = "", clipRoots = [] } = pull;
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.copyButton.value?.actionHintScope({
        scopeId: `${scopeId}:copy-button`,
        clipRoots: [this, ...clipRoots],
      }),
      this.attachmentList.value?.actionHintScope({
        scopeId: `${scopeId}:attachments`,
        clipRoots: [this, ...clipRoots],
      }),
      this.markdown.value?.actionHintScope({
        scopeId: `${scopeId}:markdown`,
        clipRoots: [this, ...clipRoots],
      }),
    );
  }

  scrollSurfaceScope({ scopeId = "", clipRoots = [] }: ScrollSurfacePull = {}) {
    return this.markdown.value?.scrollSurfaceScope({
      scopeId: `${scopeId}:markdown`,
      clipRoots: [this, ...clipRoots],
    });
  }

  private requestAgentMessage(event: Event) {
    event.stopPropagation();
    const sentByAgent = this.sentByAgent;
    if (!sentByAgent) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<AgentMessageIntentDetail>(
        "caffold:agent-message-intent",
        {
          bubbles: true,
          composed: true,
          detail: {
            type: "agent-message-details",
            sentByAgent,
            ...(sentByAgent.type === "browser-secret-result" ||
            sentByAgent.type === "voice-call" ||
            sentByAgent.type === "schedule-prompt" ||
            sentByAgent.type === "task-turn-event"
              ? { body: this.text }
              : {}),
            time: this.time,
          },
        },
      ),
    );
  }
}

function deliveryLabel(
  state: PromptSubmissionState | null,
  progress: UploadProgress | null,
) {
  switch (state) {
    case UPLOADING:
      return message(copy.uploadingPercent, {
        percent: progress?.percent ?? 0,
      });
    case SENDING:
      return message(copy.sending);
    case PROMPT_SUBMISSION_STATE.QUEUED:
      return formatStatus("queued");
    case ACCEPTED:
      return message(copy.acceptedSyncing);
    case OUTCOME_UNKNOWN:
      return message(copy.deliveryUnconfirmed);
    default:
      return "";
  }
}

// The characters of the message, with each listed file on a line of its own
// while it uploads so its bar can sit beneath it.
function messageText(
  text: string,
  lines: TaskUploadLine[],
  progress: UploadProgress | null,
) {
  const list = lines.map((line) => `- ${line.path}`).join("\n");
  if (!lines.length || !text.endsWith(`\n${list}`)) {
    return text;
  }
  const head = text.slice(0, text.length - list.length - 1);
  return html`${head}${lines.map(
    (line, index) => html`<span
      class="task-user-message-upload-line"
      data-upload-line=${index}
      style="--upload-progress: ${progress?.lines?.[index] ?? 0}"
    >- ${line.path}${
      line.done
        ? nothing
        : html`<span
            class="task-user-message-upload-bar"
            aria-hidden="true"
          ></span>`
    }</span>`,
  )}`;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-user-message": CaffoldUserMessage;
  }

  interface HTMLElementEventMap {
    "caffold:agent-message-intent": CustomEvent<AgentMessageIntentDetail>;
  }
}
