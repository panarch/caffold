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
import { directionalValue, message } from "#app/localization.js";
import { mergeScrollSurfaceScopes, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./agent-message-dialog.locale.js";
import "#tasks/components/content-dialog.js";
import type { CaffoldTaskContentDialog } from "#tasks/components/content-dialog.js";
import "./code-block.js";
import type { CaffoldTaskCodeBlock } from "./code-block.js";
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
@customElement("caffold-task-agent-message-dialog")
export class CaffoldTaskAgentMessageDialog extends CaffoldElement {
  @property({ attribute: false })
  accessor threadId = "";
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
  private readonly content = new DrawnRef<CaffoldTaskContentDialog>(this);
  private readonly body = new DrawnRef<HTMLDivElement>(this);
  private readonly headerBlock = new DrawnRef<CaffoldTaskCodeBlock>(this);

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
    if (sentByAgent.type !== "task-prompt") {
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
    const sentByAgent = this.agentMessage?.sentByAgent;
    const isBrowser = sentByAgent?.type === "browser-secret-result";
    const heading = message(isBrowser ? copy.resultTitle : copy.agentMessage);
    const time = this.agentMessage?.time ?? "";
    let subheading = "";
    let details: unknown = nothing;
    if (sentByAgent?.type === "task-prompt") {
      const { fromTaskId, requestId, replyTo } = sentByAgent;
      subheading = message(replyTo ? copy.taskReply : copy.taskRequest);
      const sender = this.sender?.threadId === fromTaskId ? this.sender : null;
      let senderValue: unknown = html`<code dir="ltr">${fromTaskId}</code>`;
      if (sender?.state === "deleted") {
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
          href=${`/tasks/${encodeURIComponent(sender.threadId)}`}
        >${sender.displayName}</a>`;
      }
      details = html`<div data-agent-message-field="sending-task">
          <dt>${message(copy.sendingTask)}</dt>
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
    } else if (sentByAgent?.type === "browser-secret-result") {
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
    const original = isBrowser
      ? [sentByAgent.header, this.agentMessage?.body].join("\n\n")
      : sentByAgent?.header;
    return html`<caffold-task-content-dialog
      ${drawn(this.content)}
      fit-content
      .heading=${heading}
      .subheading=${subheading}
      .closeLabel=${message(isBrowser ? copy.close : copy.closeAgentMessage)}
      .keyboardId=${
        this.threadId
          ? `task-agent-message:${encodeURIComponent(this.threadId)}`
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
                ${
                  time
                    ? html`<div data-agent-message-field="received">
                      <dt>${message(copy.received)}</dt>
                      <dd><time>${time}</time></dd>
                    </div>`
                    : nothing
                }
              </dl>
              <section
                class="task-agent-message-dialog-section"
                aria-labelledby="task-agent-message-header-title"
              >
                <h3 id="task-agent-message-header-title">${message(isBrowser ? copy.original : copy.receivedHeader)}</h3>
                ${keyed(
                  this.openings,
                  html`<caffold-task-code-block
                    ${drawn(this.headerBlock)}
                    .text=${original}
                    .complete=${true}
                  ></caffold-task-code-block>`,
                )}
              </section>`
          : nothing
      }</div>
    </caffold-task-content-dialog>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-agent-message-dialog": CaffoldTaskAgentMessageDialog;
  }
}
