import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { getTaskReference, type TaskReference } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { directionalValue, displayLocale, message } from "#app/localization.js";
import { callInput } from "#app/pages/(task-workspace)/voice-chat/model.js";
import { mergeScrollSurfaceScopes, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./agent-message-dialog.locale.js";
import "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import "./code-block.js";
import type { CaffoldCodeBlock } from "./code-block.js";
import type { AgentMessageIntentDetail } from "./user-message.js";

import styles from "./agent-message-dialog.css.js";

type AgentMessage = Omit<AgentMessageIntentDetail, "type">;

/**
 * A message Caffold delivered into the Task on an agent's behalf, over the
 * Task screen: who sent it, and the block the receiving agent read above it.
 * The sending Task is asked for when the dialog opens, so its name and whether
 * it can still be opened are as they are then. It belongs to one Task and
 * closes when another Task opens.
 */
@customElement("caffold-agent-message-dialog")
export class CaffoldAgentMessageDialog extends CaffoldElement {
  @property({ attribute: false })
  accessor taskId = "";
  @state()
  private accessor agentMessage: AgentMessage | null = null;
  @state()
  private accessor sender: TaskReference | null = null;
  // Counts the times a message was opened, so each opening draws a fresh
  // code block.
  @state()
  private accessor openings = 0;

  static override styles = styles;

  // Belongs to the latest opening; an answer for an earlier one is dropped.
  private senderLookup = new AbortController();
  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this.body.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly content = new DrawnRef<CaffoldContentDialog>(this);
  private readonly body = new DrawnRef<HTMLDivElement>(this);
  private readonly headerBlock = new DrawnRef<CaffoldCodeBlock>(this);

  openAgentMessage(agentMessage: AgentMessage) {
    this.senderLookup.abort();
    this.senderLookup = new AbortController();
    this.agentMessage = agentMessage;
    this.sender = null;
    this.openings += 1;

    this.performUpdate();
    this.content.value?.show();
    if (this.body.value) {
      this.body.value.scrollTop = 0;
    }

    const { sentByAgent } = agentMessage;
    if (sentByAgent.type !== "task-prompt" || "fromBotId" in sentByAgent) {
      return;
    }
    const { signal } = this.senderLookup;
    getTaskReference(sentByAgent.fromTaskId, signal).then(
      (sender) => {
        if (!signal.aborted) {
          this.sender = sender;
        }
      },
      // Without an answer the Task ID stands in for the Task.
      () => {},
    );
  }

  // Leaving the Task does not return focus to a conversation that is no
  // longer the one in front of the user.
  dismiss() {
    this.senderLookup.abort();
    this.content.value?.close(undefined, { focusOpener: false });
  }

  keyboardNavigationContexts() {
    const block = () =>
      this.headerBlock.value?.isConnected ? this.headerBlock.value : null;

    return (
      this.content.value?.keyboardNavigationContexts({
        actionHints: (pull) =>
          mergeActionHintScopes(
            this.hints.scope(pull),
            block()?.actionHintScope({
              ...pull,
              scopeId: `${pull.scopeId}:header`,
            }),
          ),
        scroll: (pull) =>
          mergeScrollSurfaceScopes(
            this.surfaces.scope(pull),
            block()?.scrollSurfaceScope({
              ...pull,
              scopeId: `${pull.scopeId}:header`,
              label: message(copy.receivedHeader),
              clipRoots: [
                ...(this.body.value ? [this.body.value] : []),
                ...(pull.clipRoots ?? []),
              ],
            }),
          ),
      }) ?? []
    );
  }

  override render() {
    const { sentByAgent, body, time } = this.agentMessage ?? {};
    let heading = message(copy.agentMessage);
    let subheading = "";
    let details: unknown = nothing;

    if (sentByAgent?.type === "task-prompt") {
      const { requestId, replyTo } = sentByAgent;
      const botId = "fromBotId" in sentByAgent ? sentByAgent.fromBotId : null;
      const fromTaskId =
        "fromTaskId" in sentByAgent ? sentByAgent.fromTaskId : null;
      subheading = message(replyTo ? copy.taskReply : copy.taskRequest);

      const sender = this.sender?.taskId === fromTaskId ? this.sender : null;
      let senderValue: unknown = html`<code dir="ltr">${fromTaskId}</code>`;
      if (botId) {
        senderValue = html`<a ${this.hints.link({ id: "sending-bot", label: botId, action: ACTION_HINT_ACTION.LINK_OPEN })} href=${`/bots/${encodeURIComponent(botId)}`}><code dir="ltr">${botId}</code></a>`;
      } else if (sender?.state === "deleted") {
        senderValue = message(copy.deletedTask);
      } else if (sender?.state === "archived") {
        senderValue = message(copy.archivedTask, {
          name: directionalValue(sender.displayName),
        });
      } else if (sender?.state === "active") {
        senderValue = html`<a
          ${this.hints.link({
            id: "sending-task",
            label: sender.displayName,
            action: ACTION_HINT_ACTION.LINK_OPEN,
          })}
          href=${`/${sender.botId ? "bots" : "tasks"}/${encodeURIComponent(sender.botId ?? sender.taskId)}`}
        >${sender.displayName}</a>`;
      }

      details = html`<div data-agent-message-field="sending-task">
          <dt>${message(botId ? copy.sendingBot : copy.sendingTask)}</dt>
          <dd>${senderValue}</dd>
        </div>
        <div data-agent-message-field="request-id">
          <dt>${message(copy.requestId)}</dt>
          <dd><code dir="ltr">${requestId}</code></dd>
        </div>
        ${
          replyTo
            ? html`<div data-agent-message-field="replied-request-id">
              <dt>${message(copy.repliedRequestId)}</dt>
              <dd><code dir="ltr">${replyTo}</code></dd>
            </div>`
            : nothing
        }`;
    } else if (sentByAgent?.type === "voice-call") {
      heading = callInput(sentByAgent.kind);
    } else if (sentByAgent?.type === "schedule-prompt") {
      heading = message(copy.scheduledRequest);
      const { name, scheduledAt, attemptedAt, timeZone } = sentByAgent;

      const timestamp = (iso: string) => {
        try {
          return new Intl.DateTimeFormat(displayLocale(), {
            timeZone,
            year: "numeric",
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23",
          }).format(new Date(iso));
        } catch {
          return iso;
        }
      };

      details = html`<div data-agent-message-field="schedule">
          <dt>${message(copy.schedule)}</dt>
          <dd><bdi>${name}</bdi></dd>
        </div>
        <div data-agent-message-field="scheduled-at">
          <dt>${message(copy.scheduledAt)}</dt>
          <dd><time datetime=${scheduledAt}>${timestamp(scheduledAt)}</time></dd>
        </div>
        <div data-agent-message-field="attempted-at">
          <dt>${message(copy.attemptedAt)}</dt>
          <dd><time datetime=${attemptedAt}>${timestamp(attemptedAt)}</time></dd>
        </div>
        <div data-agent-message-field="time-zone">
          <dt>${message(copy.zone)}</dt>
          <dd><code dir="ltr">${timeZone}</code></dd>
        </div>`;
    } else if (sentByAgent?.type === "task-turn-event") {
      heading = message(copy.taskEvent);
      details = html`<div data-agent-message-field="subscribed-task">
        <dt>${message(copy.subscribedTask)}</dt>
        <dd><bdi>${sentByAgent.title || sentByAgent.taskId}</bdi></dd>
      </div>`;
    } else if (sentByAgent?.type === "browser-secret-result") {
      heading = message(copy.resultTitle);
      details = html`<div data-agent-message-field="request-id">
        <dt>${message(copy.requestId)}</dt>
        <dd><code dir="ltr">${sentByAgent.requestId}</code></dd>
      </div>`;
    } else if (sentByAgent?.type === "worktree-continuation") {
      subheading = message(copy.worktreeContinuation);
      details = html`<div data-agent-message-field="instruction">
        <dt>${message(copy.instruction)}</dt>
        <dd dir="auto">${sentByAgent.instruction}</dd>
      </div>`;
    }

    const showOriginal = body !== undefined;
    const originalTitle = message(
      showOriginal ? copy.original : copy.receivedHeader,
    );
    const original = showOriginal
      ? [sentByAgent?.header, body].join("\n\n")
      : sentByAgent?.header;
    const received = time
      ? html`<div data-agent-message-field="received">
          <dt>${message(copy.received)}</dt>
          <dd><time>${time}</time></dd>
        </div>`
      : nothing;

    return html`<caffold-content-dialog
      ${drawn(this.content)}
      height="fit-content"
      .heading=${heading}
      .subheading=${subheading}
      .closeLabel=${message(showOriginal ? copy.close : copy.closeAgentMessage)}
      .keyboardId=${
        this.taskId
          ? `task-agent-message:${encodeURIComponent(this.taskId)}`
          : "task-agent-message"
      }
    >
      <div
        ${drawn(this.body)}
        ${this.surfaces.surface({
          id: "body",
          label: () => heading,
          clipRoots: () => [this.body.value],
        })}
        class="task-agent-message-dialog-body"
      >${
        sentByAgent
          ? html`<dl class="task-agent-message-dialog-details">
                ${details}
                ${received}
              </dl>
              <section
                class="task-agent-message-dialog-section"
                aria-labelledby="task-agent-message-header-title"
              >
                <h3 id="task-agent-message-header-title">${originalTitle}</h3>
                ${keyed(
                  this.openings,
                  html`<caffold-code-block
                    ${drawn(this.headerBlock)}
                    .text=${original}
                    .complete=${true}
                  ></caffold-code-block>`,
                )}
              </section>`
          : nothing
      }</div>
    </caffold-content-dialog>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-agent-message-dialog": CaffoldAgentMessageDialog;
  }
}
