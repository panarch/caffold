import { html, type LitElement, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  emptyActionHintScope,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { Task, TaskEvent } from "#app/api.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import {
  emptyScrollSurfaceScope,
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  ScrollSurfaces,
} from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import {
  isTaskTransportStale,
  type TaskTransportState,
} from "#tasks/runtime-state.js";
import {
  dedupeCanonicalEvents,
  eventIdentityKey,
  pendingApprovals,
} from "#tasks/task-events.js";
import "./conversation/components/active-turn.js";
import "./conversation/components/approval.js";
import type {
  ApprovalIntentDetail,
  CaffoldTaskApproval,
} from "./conversation/components/approval.js";
import "./conversation/components/assistant-message.js";
import type { SuggestedPromptIntentDetail } from "./conversation/components/assistant-message.js";
import "./conversation/components/changed-files.js";
import {
  CaffoldTaskCommand,
  type CommandDisclosureIntentDetail,
  type CommandIntentDetail,
} from "./conversation/components/command.js";
import "./conversation/components/command-dialog.js";
import type { CaffoldTaskCommandDialog } from "./conversation/components/command-dialog.js";
import {
  CaffoldTaskRunGroup,
  type RunGroupDisclosureIntentDetail,
} from "./conversation/components/run-group.js";
import "./conversation/components/markdown.js";
import {
  ARRIVING_MS,
  type MarkdownRenderedDetail,
} from "./conversation/components/markdown.js";
import "./conversation/components/markdown-preview-dialog.js";
import type { CaffoldTaskMarkdownPreviewDialog } from "./conversation/components/markdown-preview-dialog.js";
import "./conversation/components/mermaid-preview-dialog.js";
import type { CaffoldTaskMermaidPreviewDialog } from "./conversation/components/mermaid-preview-dialog.js";
import "./conversation/components/message-attachments.js";
import "./conversation/components/older-history.js";
import type {
  CaffoldTaskOlderHistory,
  OlderHistoryIntentDetail,
} from "./conversation/components/older-history.js";
import {
  CaffoldTaskToolCall,
  type ToolCallIntentDetail,
} from "./conversation/components/tool-call.js";
import "./conversation/components/tool-call-dialog.js";
import type { CaffoldTaskToolCallDialog } from "./conversation/components/tool-call-dialog.js";
import "./conversation/components/user-message.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { containsAcrossShadowRoots } from "#app/shadow-roots.js";
import type { UploadProgress } from "./conversation/components/user-message.js";
import {
  CaffoldTaskWorkDetails,
  type WorkDetailsDisclosureIntentDetail,
} from "./conversation/components/work-details.js";
import {
  type ConversationEntry,
  conversationEntries,
  type ThinkingEntry,
} from "./conversation/entries.js";

import secondaryButton from "#app/component-styles/secondary-button.css.js";
import styles from "./conversation.css.js";

// What the Task screen hands the conversation: the Task, its events, how far
// its history has been read, and how the last change arrived. `updateKind`
// says where the reader should be after it: kept at the bottom, at the bottom
// only if they were there, kept in place above what was prepended, or where
// they were.
export interface ConversationSnapshot {
  threadId: string;
  task: Task | null;
  events: TaskEvent[];
  eventsPage: { nextCursor: string | null };
  loadingOlder: boolean;
  detailError: Error | null;
  historyError: Error | null;
  transportState: TaskTransportState;
  updateKind: "bottom" | "live" | "prepend" | "preserve" | null;
}

// What the conversation asks of the Task screen.
export type ConversationIntent =
  | { type: "retry-detail" }
  | { type: "approval"; approvalId: string; decision: string }
  | { type: "suggested-prompt"; prompt: string }
  | { type: "older-history"; retry?: boolean };

// Where a reader was in the conversation: the first event in view and how far
// from the top it stood, and whether they were at the bottom.
interface ScrollSnapshot {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  atBottom: boolean;
  anchorEventId: string;
  anchorOffset: number | null;
}

// A disclosure the person just toggled, and where its summary stood. Its
// owner opens or closes it after the click; the conversation then moves so the
// summary stays under the pointer.
type DisclosureTarget = { open: boolean } & (
  | { owner: "conversation"; key: string }
  | { owner: "work-details"; identity: string; key: string }
  | { owner: "command"; commandKey: string }
  | { owner: "run-group"; identity: string }
);

type DisclosureAnchor = DisclosureTarget & { offset: number };

// The transcript components whose rendered sizes determine the reader's place.
const CONVERSATION_COMPONENTS = [
  "caffold-task-active-turn",
  "caffold-task-approval",
  "caffold-task-assistant-message",
  "caffold-task-assistant-message-copy-button",
  "caffold-task-assistant-message-suggested-prompts",
  "caffold-task-changed-files",
  "caffold-task-command",
  "caffold-task-run-group",
  "caffold-task-markdown",
  "caffold-task-code-block",
  "caffold-task-message-attachments",
  "caffold-task-older-history",
  "caffold-task-tool-call",
  "caffold-task-user-message",
  "caffold-task-work-details",
].join(", ");

// A part of an entry, which the conversation pulls Action Hints and Scroll
// surfaces from.
interface EntryPart {
  actionHintScope(pull: ActionHintPull): ReturnType<ActionHints["scope"]>;
  scrollSurfaceScope?(
    pull: ScrollSurfacePull,
  ): ReturnType<ScrollSurfaces["scope"]>;
}

/**
 * A Task's conversation: its entries in order, the row that reads older
 * messages, the reader's place in it, and the dialogs opened from its entries.
 *
 * The Task screen hands it each snapshot, and the conversation draws it at
 * once, entries and all, then keeps the reader's place: at the bottom while new
 * work arrives, on the entry they were reading otherwise, and under the summary
 * of a disclosure they toggled. The Task screen and the place it keeps both
 * read the drawn conversation right after the change, so no part of it is left
 * to draw later.
 */
@customElement("caffold-task-conversation")
export class CaffoldTaskConversation extends CaffoldElement {
  static override styles = [
    scopedStyle(secondaryButton, ".task-secondary-button"),
    styles,
  ];

  snapshot: ConversationSnapshot = {
    threadId: "",
    task: null,
    events: [],
    eventsPage: { nextCursor: null },
    loadingOlder: false,
    detailError: null,
    historyError: null,
    transportState: "idle",
    updateKind: null,
  };
  active = true;
  private scrollByThread = new Map<string, ScrollSnapshot>();
  // Which Thinking disclosures each Task's reader left open or closed.
  private disclosureByThread = new Map<string, Map<string, boolean>>();
  private pendingDisclosureAnchorByThread = new Map<string, DisclosureAnchor>();
  // The place to keep while Markdown is still being drawn.
  private pendingMarkdownScrollByThread = new Map<string, ScrollSnapshot>();
  // How far a message's files have gone up. It is kept here to hand to a
  // message drawn anew, as when its Task is opened again mid-upload.
  private uploadProgressByEvent = new Map<string, UploadProgress>();
  private resizeObserver: ResizeObserver | null = null;
  // Where the conversation last put its scroll at its end itself, until the
  // scroll moves from there.
  private placedEndTop: number | null = null;
  // The entries last drawn, which the keyboard modes read their parts by.
  private shownEntries: ConversationEntry[] = [];
  private readonly scrollerElement = new DrawnRef<HTMLDivElement>(this);
  private readonly column = new DrawnRef<HTMLDivElement>(this);
  // The column's contents, which slide while the column clips them.
  private readonly flow = new DrawnRef<HTMLDivElement>(this);
  private readonly list = new DrawnRef<HTMLOListElement>(this);
  private readonly commandDialog = new DrawnRef<CaffoldTaskCommandDialog>(this);
  private readonly toolCallDialog = new DrawnRef<CaffoldTaskToolCallDialog>(
    this,
  );
  private readonly markdownPreviewDialog =
    new DrawnRef<CaffoldTaskMarkdownPreviewDialog>(this);
  private readonly mermaidPreviewDialog =
    new DrawnRef<CaffoldTaskMermaidPreviewDialog>(this);
  private readonly olderHistoryElement = new DrawnRef<CaffoldTaskOlderHistory>(
    this,
  );
  // Each entry's parts, by what they are and the entry's identity.
  private readonly parts = new DrawnRefs<Element>(this);
  private readonly approvals = new DrawnRefs<CaffoldTaskApproval>(this);
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollerElement.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);

  override connectedCallback() {
    super.connectedCallback();
    this.active = true;
    this.draw(null);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.dismissDialogs();
    this.rememberScroll();
    this.active = false;
    this.pendingDisclosureAnchorByThread.delete(this.snapshot.threadId);
    this.pendingMarkdownScrollByThread.delete(this.snapshot.threadId);
    this.disconnectResizeObserver();
  }

  setSnapshot(snapshot: Partial<ConversationSnapshot> = {}) {
    const previousSnapshot = this.snapshot;
    const previousThreadId = previousSnapshot.threadId;
    const nextSnapshot: ConversationSnapshot = {
      ...previousSnapshot,
      ...snapshot,
      threadId: snapshot.threadId ?? "",
      task: snapshot.task ?? null,
      events: [...(snapshot.events ?? [])],
      eventsPage: snapshot.eventsPage ?? { nextCursor: null },
      loadingOlder: Boolean(snapshot.loadingOlder),
      detailError: snapshot.detailError ?? null,
      historyError: snapshot.historyError ?? null,
      transportState: snapshot.transportState ?? "idle",
      updateKind: snapshot.updateKind ?? null,
    };
    if (sameConversationSnapshot(previousSnapshot, nextSnapshot)) {
      this.snapshot = {
        ...previousSnapshot,
        updateKind: nextSnapshot.updateKind,
      };
      if (nextSnapshot.updateKind === "bottom") {
        const scroller = this.scroller();
        if (scroller) {
          this.placeScroll(scroller, maxScrollTop(scroller), true);
          this.rememberScroll();
        }
      }
      return false;
    }
    const previousScroll =
      this.pendingMarkdownScrollByThread.get(previousThreadId) ??
      this.rememberScroll(previousThreadId);
    const nextThreadId = nextSnapshot.threadId;
    if (previousThreadId !== nextThreadId || !nextSnapshot.task) {
      this.dismissDialogs();
      this.pendingDisclosureAnchorByThread.delete(previousThreadId);
      this.pendingMarkdownScrollByThread.delete(previousThreadId);
    }
    this.snapshot = nextSnapshot;
    const storedScroll = this.scrollByThread.get(nextThreadId) ?? null;
    // Only a conversation already on screen gives a place read off the
    // screen; one shown again, as when its Task opens again, has only the
    // place it was left at.
    const wasOnScreen =
      previousThreadId === nextThreadId && previousScroll !== null;
    this.draw(
      previousThreadId === nextThreadId
        ? (previousScroll ?? storedScroll)
        : storedScroll,
      wasOnScreen,
    );
    this.toolCallDialog.value?.follow(nextSnapshot.events);
    return true;
  }

  setPromptUploadProgress(eventId: string, progress: UploadProgress | null) {
    if (progress) {
      this.uploadProgressByEvent.set(eventId, progress);
    } else {
      this.uploadProgressByEvent.delete(eventId);
    }
    this.drawNow();
  }

  setApprovalError(approvalId: string, error: Error | null) {
    const card = this.approvalComponents().find(
      (candidate) => candidate.approvalId === approvalId,
    );
    if (!card) {
      return;
    }
    const previousScroll = this.rememberScroll();
    card.setError(error);
    this.drawNow();
    this.restoreScroll(previousScroll);
  }

  setActive(active: boolean) {
    const nextActive = Boolean(active);
    if (this.active === nextActive) {
      return;
    }
    if (!nextActive) {
      this.dismissDialogs();
      this.rememberScroll();
      this.active = false;
      this.pendingDisclosureAnchorByThread.delete(this.snapshot.threadId);
      this.pendingMarkdownScrollByThread.delete(this.snapshot.threadId);
      this.disconnectResizeObserver();
      this.drawNow();
      return;
    }
    this.active = true;
    this.drawNow();
    this.reconcileViewportResize();
    this.bindResizeObserver();
  }

  reconcileViewportResize() {
    const scroller = this.scroller();
    const previousScroll = this.scrollByThread.get(this.snapshot.threadId);
    if (!scroller || !previousScroll) {
      return;
    }
    if (previousScroll.atBottom) {
      this.followBottom(scroller, previousScroll.scrollTop);
    } else {
      this.restoreAnchor(scroller, previousScroll);
    }
    this.rememberScroll();
  }

  hasScrollSnapshot(threadId: string) {
    return this.scrollByThread.has(threadId);
  }

  override render() {
    const { threadId } = this.snapshot;
    return html`
      ${this.renderTranscript()}
      <caffold-task-command-dialog
        ${drawn(this.commandDialog)} .threadId=${threadId}
      ></caffold-task-command-dialog>
      <caffold-task-tool-call-dialog
        ${drawn(this.toolCallDialog)} .threadId=${threadId}
      ></caffold-task-tool-call-dialog>
      <caffold-task-markdown-preview-dialog
        ${drawn(this.markdownPreviewDialog)} .threadId=${threadId}
      ></caffold-task-markdown-preview-dialog>
      <caffold-task-mermaid-preview-dialog
        ${drawn(this.mermaidPreviewDialog)} .threadId=${threadId}
      ></caffold-task-mermaid-preview-dialog>
    `;
  }

  private renderTranscript() {
    const { task, threadId, historyError, detailError } = this.snapshot;
    if (!task) {
      return nothing;
    }
    const controlsDisabled = isTaskTransportStale(this.snapshot.transportState);
    const entries = conversationEntries(
      this.snapshot.events,
      task,
      pendingApprovals(this.snapshot.events),
      { controlsDisabled },
    );
    this.shownEntries = entries;
    return html`
      <div
        ${drawn(this.scrollerElement)}
        ${this.surfaces.surface({
          id: "scroll",
          clipRoots: () => [this, this.scrollerElement.value],
        })}
        class="task-conversation-scroll"
        @scroll=${this.handleScroll}
        @wheel=${this.takeHold}
        @touchstart=${this.takeHold}
        @pointerdown=${this.takeHold}
        @keydown=${this.takeHold}
        @caffold:task-approval-intent=${this.sendApproval}
        @caffold:task-suggested-prompt-intent=${this.sendSuggestedPrompt}
        @caffold:task-older-history-intent=${this.requestOlderHistory}
        @caffold:task-command-intent=${this.openCommandOutput}
        @caffold:task-tool-call-intent=${this.openToolCallDetails}
        @caffold:task-markdown-preview-intent=${this.previewMarkdown}
        @caffold:task-mermaid-preview-intent=${this.previewMermaid}
        @caffold:task-command-disclosure-intent=${this.holdCommandAnchor}
        @caffold:task-run-group-disclosure-intent=${this.holdGroupAnchor}
        @caffold:task-work-details-disclosure-intent=${this.holdWorkAnchor}
        @caffold:task-markdown-rendered=${this.handleMarkdownRendered}
      >
        <div ${drawn(this.column)} class="task-conversation-column">
          <div ${drawn(this.flow)} class="task-conversation-flow">
            <div class="task-conversation-notices">${
              detailError
                ? html`<div
                    class="task-detail-load-error task-detail-load-error-inline"
                    role="alert"
                  >
                    <p>Task details could not be refreshed.</p>
                    <p class="task-load-error-message">${detailError.message}</p>
                    <button
                      ${this.hints.button({
                        id: "retry-detail",
                        label: "Retry",
                        action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                      })}
                      type="button"
                      class="task-secondary-button"
                      data-task-action="retry-task-detail"
                      data-conversation-action="retry-detail"
                      @click=${this.retryDetail}
                    >Retry</button>
                  </div>`
                : nothing
            }</div>
            <caffold-task-older-history
              ${drawn(this.olderHistoryElement)}
              .threadId=${threadId}
              .hasOlder=${Boolean(this.snapshot.eventsPage.nextCursor)}
              .loading=${this.snapshot.loadingOlder}
              .error=${historyError?.message ?? null}
              .active=${this.active}
            ></caffold-task-older-history>
            <ol
              ${drawn(this.list)}
              class="task-conversation"
              aria-label="Task conversation"
            >${keyed(
              threadId,
              repeat(
                entries,
                (entry) => entry.identity,
                (entry) => this.entryTemplate(entry, controlsDisabled),
              ),
            )}</ol>
          </div>
        </div>
      </div>
    `;
  }

  override updated() {
    const { transportState } = this.snapshot;
    if (this.dataset.transportState !== transportState) {
      this.dataset.transportState = transportState;
    }
  }

  keyboardNavigationContexts() {
    if (!this.active || !this.snapshot.task) return [];
    return mergeKeyboardNavigationContexts(
      this.commandDialog.value?.keyboardNavigationContexts() ?? [],
      this.toolCallDialog.value?.keyboardNavigationContexts() ?? [],
      this.markdownPreviewDialog.value?.keyboardNavigationContexts() ?? [],
      this.mermaidPreviewDialog.value?.keyboardNavigationContexts() ?? [],
    );
  }

  actionHintScope({
    scopeId = "",
    clipRoots = [],
    ...pull
  }: ActionHintPull = {}) {
    const target = scopeId || `task:${this.snapshot.threadId}:conversation`;
    const own = this.hints.scope({ ...pull, scopeId: target, clipRoots });
    if (!this.active || !this.snapshot.task) {
      return emptyActionHintScope();
    }
    const scroller = this.scrollerElement.value;
    const partClipRoots = [this, scroller, this.list.value, ...clipRoots];
    return mergeActionHintScopes(
      own,
      this.olderHistoryElement.value?.actionHintScope({
        scopeId: `${target}:older-history`,
        clipRoots: present([this, scroller, ...clipRoots]),
      }),
      ...this.shownEntries.flatMap((entry) =>
        this.entryParts(entry).map(({ kind, part }) =>
          part.actionHintScope({
            scopeId: `${target}:${kind}:${entry.identity}`,
            clipRoots: present(partClipRoots),
          }),
        ),
      ),
    );
  }

  scrollSurfaceScope({
    scopeId = "",
    clipRoots = [],
    ...pull
  }: ScrollSurfacePull = {}) {
    const target = scopeId || `task:${this.snapshot.threadId}:conversation`;
    const own = this.surfaces.scope({
      ...pull,
      scopeId: target,
      label: "Conversation",
      clipRoots,
    });
    if (!this.active || !this.snapshot.task) {
      return emptyScrollSurfaceScope();
    }
    const partClipRoots = present([
      this,
      this.scrollerElement.value,
      this.list.value,
      ...clipRoots,
    ]);
    return mergeScrollSurfaceScopes(
      own,
      ...this.shownEntries.flatMap((entry) =>
        this.entryParts(entry).map(({ kind, part }) =>
          part.scrollSurfaceScope?.({
            scopeId: `${target}:${kind}:${entry.identity}`,
            clipRoots: partClipRoots,
          }),
        ),
      ),
    );
  }

  scroller() {
    return this.scrollerElement.value ?? null;
  }

  conversationList() {
    return this.list.value ?? null;
  }

  olderHistory() {
    return this.olderHistoryElement.value ?? null;
  }

  approvalComponents() {
    return this.shownEntries.flatMap((entry) =>
      entry.kind === "approvals"
        ? entry.requests.flatMap((request) => {
            const card = this.approvals.get(request.approvalId ?? "");
            return card ? [card] : [];
          })
        : [],
    );
  }

  // The components an entry draws, each with the name its scope goes by.
  private entryParts(entry: ConversationEntry) {
    const part = (kind: string, key = kind) => {
      const found = this.parts.get(`${key}:${entry.identity}`);
      return found ? [{ kind, part: found as unknown as EntryPart }] : [];
    };
    switch (entry.kind) {
      case "user-message":
      case "assistant-message":
        return part("message");
      case "generated-image":
        return part("attachments");
      case "thinking":
        return part("thinking");
      case "command":
        return part("command");
      case "tool-call":
        return part("tool-call");
      case "run-group":
        return part("run-group");
      case "turn-work":
        return part("work-details");
      case "approvals":
        return entry.requests.flatMap((request) => {
          const card = this.approvals.get(request.approvalId ?? "");
          return card
            ? [
                {
                  kind: `approval:${encodeURIComponent(card.approvalId)}`,
                  part: card as EntryPart,
                },
              ]
            : [];
        });
      default:
        return [];
    }
  }

  private entryTemplate(entry: ConversationEntry, controlsDisabled: boolean) {
    const { threadId } = this.snapshot;
    switch (entry.kind) {
      case "status":
        return html`<li
          class="task-event task-event-status"
          data-event-id=${entry.eventId || nothing}
          data-event-type=${entry.eventType}
          data-event-status=${entry.status}
        >
          <span class="task-status-chip">${entry.summary}</span>
          ${observedTime(entry.time)}
        </li>`;
      case "user-message":
        return html`<li
          class="task-event task-message"
          data-event-id=${entry.eventId || nothing}
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
          data-message-role="user"
        >
          <caffold-task-user-message
            ${drawn(this.parts.of(`message:${entry.identity}`))}
            .text=${entry.text}
            .attachments=${entry.attachments}
            .deliveryState=${entry.deliveryState}
            .time=${entry.time}
            .uploadLines=${entry.uploadLines}
            .uploadProgress=${
              this.uploadProgressByEvent.get(entry.eventId) ?? null
            }
          ></caffold-task-user-message>
        </li>`;
      case "generated-image":
        return html`<li
          class="task-event task-message"
          data-event-id=${entry.eventId || nothing}
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
          data-message-role="assistant"
        >
          <div class="task-message-header">${observedTime(entry.time)}</div>
          <caffold-task-message-attachments
            ${drawn(this.parts.of(`attachments:${entry.identity}`))}
            .attachments=${entry.attachments}
          ></caffold-task-message-attachments>
        </li>`;
      case "assistant-message":
        return html`<li
          class="task-event task-assistant-message"
          data-event-id=${entry.eventId || nothing}
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
        >
          <caffold-task-assistant-message
            ${drawn(this.parts.of(`message:${entry.identity}`))}
            .event=${entry.event}
            .phase=${entry.phase}
            .turnCompletedMs=${entry.turnCompletedMs}
            .controlsDisabled=${controlsDisabled}
          ></caffold-task-assistant-message>
        </li>`;
      case "thinking":
        return html`<li
          ${drawn(this.parts.of(`entry:${entry.identity}`))}
          class="task-event task-thinking"
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
          data-thinking-state=${entry.state}
        >
          <details
            ?open=${this.thinkingOpen(entry)}
            data-disclosure-key=${entry.disclosureKey || nothing}
            @toggle=${this.followThinking}
          >
            <summary
              ${this.hints.disclosure({
                id: `thinking:${encodeURIComponent(
                  entry.identity,
                )}:${encodeURIComponent(entry.disclosureKey)}`,
                label: `${
                  this.thinkingOpen(entry) ? "Collapse" : "Expand"
                } Thinking`,
                action: ACTION_HINT_ACTION.DISCLOSURE_TOGGLE,
                anchor: () =>
                  this.parts.get(`thinking-chevron:${entry.identity}`) as
                    | HTMLElement
                    | undefined,
                owner: () => this.parts.get(`entry:${entry.identity}`),
                clipRoots: () => [this.list.value],
                when: entry.disclosureKey.startsWith("thinking:"),
              })}
              @click=${this.toggleThinking}
            >
              <span class="task-thinking-label">
                <span>Thinking</span>
                <span
                  ${drawn(this.parts.of(`thinking-chevron:${entry.identity}`))}
                  class="task-thinking-disclosure-chevron"
                  aria-hidden="true"
                ></span>
              </span>
              ${observedTime(entry.time)}
            </summary>
            <div class="task-thinking-content">
              <caffold-task-markdown
                ${drawn(this.parts.of(`thinking:${entry.identity}`))}
                thread-id=${entry.threadId || nothing}
                .fileLinks=${entry.fileLinks}
                .markdown=${entry.text}
              ></caffold-task-markdown>
            </div>
          </details>
        </li>`;
      case "tool":
        return html`<li
          class="task-event task-tool-card"
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
          data-tool-tone=${entry.tone}
        >
          <header>
            <strong>${entry.label}</strong>
            ${observedTime(entry.time)}
          </header>
          <pre
            ${this.surfaces.surface({
              id: `tool-output:${entry.identity}:scroll`,
              label: () => `${entry.label || "Tool"} output`,
              axes: ["horizontal"],
              clipRoots: () => [this, this.list.value],
            })}
          >${entry.text}</pre>
        </li>`;
      case "tool-call":
        return html`<li
          class="task-event task-tool-call"
          data-event-id=${entry.eventId || nothing}
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
        >
          <caffold-task-tool-call
            ${drawn(this.parts.of(`tool-call:${entry.identity}`))}
            .event=${entry.event}
          ></caffold-task-tool-call>
        </li>`;
      case "command":
        return html`<li
          class="task-event task-command"
          data-event-id=${entry.eventId || nothing}
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
        >
          <caffold-task-command
            ${drawn(this.parts.of(`command:${entry.identity}`))}
            .event=${entry.event}
          ></caffold-task-command>
        </li>`;
      case "run-group":
        return html`<li
          ${drawn(this.parts.of(`entry:${entry.identity}`))}
          class="task-event task-run-group"
          data-event-id=${entry.eventId || nothing}
          data-conversation-entry-key=${entry.identity}
          data-event-type=${
            entry.runKind === "command" ? "command_execution" : "tool_call"
          }
        >
          <caffold-task-run-group
            ${drawn(this.parts.of(`run-group:${entry.identity}`))}
            .identity=${entry.identity}
            .runKind=${entry.runKind}
            .events=${entry.events}
          ></caffold-task-run-group>
        </li>`;
      case "file-change":
        return html`<li
          class="task-event task-file-change"
          data-event-id=${entry.eventId || nothing}
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
        >
          <article>
            <header>
              <strong>Files changed</strong>
              ${observedTime(entry.time)}
            </header>
            <p>${entry.summary}</p>
            <caffold-task-changed-files
              .files=${entry.files}
            ></caffold-task-changed-files>
          </article>
        </li>`;
      case "turn-work":
        return html`<li
          class="task-event task-turn-work"
          data-turn-id=${entry.turnId}
          data-conversation-entry-key=${entry.identity}
        >
          <caffold-task-work-details
            ${drawn(this.parts.of(`work-details:${entry.identity}`))}
            .identity=${entry.identity}
            .label=${entry.label}
            .updateText=${entry.updateText}
            .events=${entry.events}
            .filePathPresentationBase=${entry.filePathPresentationBase}
          ></caffold-task-work-details>
        </li>`;
      case "approvals":
        return html`<li
          class="task-event task-approval-flow"
          data-conversation-entry-key=${entry.identity}
        >
          <section
            class="task-approvals"
            aria-label="Pending approvals"
          >${repeat(
            entry.requests,
            (request) => request.approvalId ?? "",
            (request) => html`<caffold-task-approval
              ${drawn(this.approvals.of(request.approvalId ?? ""))}
              data-approval-id=${request.approvalId ?? ""}
              .threadId=${threadId}
              .request=${request}
              .disabled=${controlsDisabled}
              .active=${this.active}
            ></caffold-task-approval>`,
          )}</section>
        </li>`;
      case "active-turn":
        return html`<li
          class="task-event task-turn-active"
          data-active-turn-started-ms=${entry.startedMs ?? nothing}
          data-turn-id=${entry.turnId}
          data-conversation-entry-key=${entry.identity}
        >
          <caffold-task-active-turn
            .startedMs=${entry.startedMs}
            .state=${entry.state}
            .active=${this.active}
          ></caffold-task-active-turn>
        </li>`;
    }
  }

  // Draws the snapshot and keeps the reader's place. For a reader who was
  // looking at the conversation's bottom, what a live change added slides into
  // view once for the whole drawing: from where the bottom stood before it to
  // where it stands after, whatever the drawing removed and added between.
  private draw(previousScroll: ScrollSnapshot | null, wasOnScreen = false) {
    this.drawAndKeepPlace(previousScroll);
    if (
      wasOnScreen &&
      this.snapshot.updateKind === "live" &&
      previousScroll?.atBottom
    ) {
      this.slideUpFrom(previousScroll.scrollTop);
    }
  }

  private drawAndKeepPlace(previousScroll: ScrollSnapshot | null) {
    this.drawNow();
    const threadId = this.snapshot.threadId;
    if (!this.snapshot.task) {
      this.pendingDisclosureAnchorByThread.delete(threadId);
      this.pendingMarkdownScrollByThread.delete(threadId);
      this.disconnectResizeObserver();
      return;
    }
    const hasPendingMarkdown = this.hasPendingMarkdownRender();
    if (hasPendingMarkdown && previousScroll && !previousScroll.atBottom) {
      this.pendingMarkdownScrollByThread.set(threadId, previousScroll);
    } else if (!hasPendingMarkdown) {
      this.pendingMarkdownScrollByThread.delete(threadId);
    }
    this.restoreScroll(
      this.pendingMarkdownScrollByThread.get(threadId) ?? previousScroll,
    );
    this.restorePendingDisclosureAnchor(this.scroller(), threadId);
    this.bindResizeObserver();
    if (!this.pendingMarkdownScrollByThread.has(threadId)) {
      this.rememberScroll();
    }
  }

  // Lit would draw each component in the microtask after its values change,
  // and a component's children after it. This runs those updates now, the
  // conversation's own first, until none waits.
  private drawNow() {
    this.requestUpdate();
    this.performUpdate();
    for (
      let waiting = this.waitingComponents();
      waiting.length;
      waiting = this.waitingComponents()
    ) {
      for (const component of waiting) {
        (component as unknown as { performUpdate(): void }).performUpdate();
      }
    }
  }

  private waitingComponents() {
    const scroller = this.scrollerElement.value;
    return scroller
      ? componentsBelow(scroller).filter(
          (component) => component.isUpdatePending,
        )
      : [];
  }

  private thinkingOpen(entry: ThinkingEntry) {
    return (
      this.disclosureByThread
        .get(this.snapshot.threadId)
        ?.get(entry.disclosureKey) ?? entry.state === "active"
    );
  }

  // A Thinking disclosure has opened or closed, so its Action Hint says the
  // other.
  private followThinking() {
    this.requestUpdate();
  }

  // The summary toggles the native disclosure; drawing again keeps what the
  // person chose.
  private toggleThinking(event: Event) {
    const summary = event.currentTarget;
    if (!(summary instanceof Element)) {
      return;
    }
    const disclosure = summary.parentElement;
    const threadId = this.snapshot.threadId;
    const key = (disclosure?.dataset.disclosureKey ?? "").trim();
    if (!(disclosure instanceof HTMLDetailsElement) || !key || !threadId) {
      return;
    }
    const open = !disclosure.open;
    this.holdDisclosureAnchor(
      { owner: "conversation", key, open },
      summary.getBoundingClientRect().top,
      summary,
    );
    let state = this.disclosureByThread.get(threadId);
    if (!state) {
      state = new Map();
      this.disclosureByThread.set(threadId, state);
    }
    state.set(key, open);
  }

  private retryDetail(event: Event) {
    event.stopPropagation();
    this.dispatchIntent({ type: "retry-detail" });
  }

  private sendApproval(event: CustomEvent<ApprovalIntentDetail>) {
    const owner = this.approvalComponents().find(
      (card) => card === event.target,
    );
    if (!owner) {
      return;
    }
    event.stopPropagation();
    const { threadId, approvalId, decision } = event.detail;
    if (
      !this.active ||
      isTaskTransportStale(this.snapshot.transportState) ||
      threadId !== this.snapshot.threadId ||
      owner.approvalId !== approvalId
    ) {
      return;
    }
    this.dispatchIntent({ type: "approval", approvalId, decision });
  }

  // A suggested request goes to the Composer only while one could be sent from
  // there, and only from a message this conversation is showing.
  private sendSuggestedPrompt(event: CustomEvent<SuggestedPromptIntentDetail>) {
    const owner = event.target;
    if (
      !(owner instanceof HTMLElement) ||
      !this.conversationList()?.contains(owner)
    ) {
      return;
    }
    event.stopPropagation();
    const { threadId, prompt } = event.detail;
    if (
      !this.active ||
      isTaskTransportStale(this.snapshot.transportState) ||
      threadId !== this.snapshot.threadId ||
      !prompt.trim()
    ) {
      return;
    }
    this.dispatchIntent({ type: "suggested-prompt", prompt });
  }

  private requestOlderHistory(event: CustomEvent<OlderHistoryIntentDetail>) {
    if (
      event.target !== this.olderHistory() ||
      event.detail.threadId !== this.snapshot.threadId ||
      !this.active
    ) {
      return;
    }
    event.stopPropagation();
    this.dispatchIntent({ type: "older-history", retry: event.detail.retry });
  }

  private openCommandOutput(event: CustomEvent<CommandIntentDetail>) {
    // The element that sent it: a command in Work details' root reaches this
    // root with Work details as its target.
    const owner = event.composedPath()[0];
    if (
      !(owner instanceof CaffoldTaskCommand) ||
      !containsAcrossShadowRoots(this, owner)
    ) {
      return;
    }
    event.stopPropagation();
    if (event.detail.type !== "command-output") {
      return;
    }
    const { commandKey } = event.detail;
    const command = dedupeCanonicalEvents(this.snapshot.events).find(
      (entry) =>
        entry.type === "command_execution" &&
        eventIdentityKey(entry) === commandKey,
    );
    if (command) {
      this.commandDialog.value?.openCommand(command);
    }
  }

  private openToolCallDetails(event: CustomEvent<ToolCallIntentDetail>) {
    // The element that sent it: a tool call in Work details' root reaches this
    // root with Work details as its target.
    const owner = event.composedPath()[0];
    if (
      !(owner instanceof CaffoldTaskToolCall) ||
      !containsAcrossShadowRoots(this, owner)
    ) {
      return;
    }
    event.stopPropagation();
    if (event.detail.type !== "tool-call-details") {
      return;
    }
    const { toolCallKey } = event.detail;
    const toolCall = dedupeCanonicalEvents(this.snapshot.events).find(
      (entry) =>
        entry.type === "tool_call" && eventIdentityKey(entry) === toolCallKey,
    );
    if (toolCall) {
      this.toolCallDialog.value?.openToolCall(toolCall);
    }
  }

  private previewMarkdown(
    event: HTMLElementEventMap["caffold:task-markdown-preview-intent"],
  ) {
    event.stopPropagation();
    this.markdownPreviewDialog.value?.openMarkdown(event.detail);
  }

  private previewMermaid(
    event: HTMLElementEventMap["caffold:task-mermaid-preview-intent"],
  ) {
    event.stopPropagation();
    this.mermaidPreviewDialog.value?.openMermaid(event.detail);
  }

  private dismissDialogs() {
    this.commandDialog.value?.dismiss();
    this.toolCallDialog.value?.dismiss();
    this.markdownPreviewDialog.value?.dismiss();
    this.mermaidPreviewDialog.value?.dismiss();
  }

  private holdCommandAnchor(event: CustomEvent<CommandDisclosureIntentDetail>) {
    const owner = event.composedPath()[0];
    if (
      !(owner instanceof CaffoldTaskCommand) ||
      !containsAcrossShadowRoots(this, owner)
    ) {
      return;
    }
    event.stopPropagation();
    const { commandKey, open } = event.detail;
    if (commandKey) {
      this.holdDisclosureAnchor(
        { owner: "command", commandKey, open },
        owner.disclosureAnchorTop(),
        owner,
      );
    }
  }

  private holdGroupAnchor(event: CustomEvent<RunGroupDisclosureIntentDetail>) {
    const owner = event.composedPath()[0];
    if (
      !(owner instanceof CaffoldTaskRunGroup) ||
      !containsAcrossShadowRoots(this, owner)
    ) {
      return;
    }
    event.stopPropagation();
    const { identity, open } = event.detail;
    if (identity) {
      this.holdDisclosureAnchor(
        { owner: "run-group", identity, open },
        owner.disclosureAnchorTop(),
        owner,
      );
    }
  }

  private holdWorkAnchor(
    event: CustomEvent<WorkDetailsDisclosureIntentDetail>,
  ) {
    const owner = event.composedPath()[0];
    if (
      !(owner instanceof CaffoldTaskWorkDetails) ||
      !containsAcrossShadowRoots(this, owner)
    ) {
      return;
    }
    event.stopPropagation();
    const { identity, key, open } = event.detail;
    if (identity && key) {
      this.holdDisclosureAnchor(
        { owner: "work-details", identity, key, open },
        owner.disclosureAnchorTop(key),
        owner,
      );
    }
  }

  private handleMarkdownRendered(event: CustomEvent<MarkdownRenderedDetail>) {
    const scroller = this.scroller();
    if (!scroller) {
      return;
    }
    event.stopPropagation();
    const threadId = this.snapshot.threadId;
    const pendingMarkdownScroll =
      this.pendingMarkdownScrollByThread.get(threadId);
    if (pendingMarkdownScroll) {
      this.restoreScroll(pendingMarkdownScroll);
      if (!this.hasPendingMarkdownRender()) {
        this.pendingMarkdownScrollByThread.delete(threadId);
        this.rememberScroll(threadId);
      }
      return;
    }
    const { before, nextScrollHeight } = event.detail;
    // Drawing can pull the scroll back, as when it takes a loading notice
    // away at the end, so the place before it decides.
    if (
      before?.atBottom ||
      this.atPlacedEnd(before?.scrollTop ?? scroller.scrollTop)
    ) {
      this.followBottom(scroller, before?.scrollTop ?? null);
    } else if (
      this.restoreAnchor(scroller, this.scrollByThread.get(threadId) ?? null)
    ) {
      // Preserve the current event while Markdown replaces fallback text.
    } else if (before?.aboveViewport && nextScrollHeight !== null) {
      this.placeScroll(
        scroller,
        Math.min(
          before.scrollTop + (nextScrollHeight - before.scrollHeight),
          maxScrollTop(scroller),
        ),
      );
    }
    this.rememberScroll();
  }

  private handleScroll() {
    const scroller = this.scroller();
    if (scroller && !this.atPlacedEnd(scroller.scrollTop)) {
      this.placedEndTop = null;
    }
    this.rememberScroll();
    if (
      !scroller ||
      this.snapshot.loadingOlder ||
      this.snapshot.historyError ||
      !this.snapshot.eventsPage.nextCursor ||
      scroller.scrollTop > 32
    ) {
      return;
    }
    this.dispatchIntent({ type: "older-history" });
  }

  private dispatchIntent(intent: ConversationIntent) {
    this.dispatchEvent(
      new CustomEvent<ConversationIntent>("caffold:task-conversation-intent", {
        bubbles: true,
        composed: true,
        detail: intent,
      }),
    );
  }

  private captureScroll(): ScrollSnapshot | null {
    const scroller = this.scroller();
    if (!scroller || scroller.clientHeight === 0) {
      return null;
    }
    const scrollerRect = scroller.getBoundingClientRect();
    const events = this.eventEntries();
    const anchor =
      events.find((event) => {
        const rect = event.getBoundingClientRect();
        return (
          rect.top >= scrollerRect.top + 1 && rect.top < scrollerRect.bottom - 1
        );
      }) ??
      events.find(
        (event) => event.getBoundingClientRect().bottom > scrollerRect.top + 1,
      );
    return {
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      atBottom:
        isScrolledToBottom(scroller) || this.atPlacedEnd(scroller.scrollTop),
      anchorEventId: anchor?.dataset.eventId ?? "",
      anchorOffset: anchor
        ? anchor.getBoundingClientRect().top - scrollerRect.top
        : null,
    };
  }

  private rememberScroll(threadId = this.snapshot.threadId) {
    const scroll = this.captureScroll();
    if (scroll && threadId) {
      this.scrollByThread.set(threadId, scroll);
    }
    return scroll;
  }

  private restoreScroll(previousScroll: ScrollSnapshot | null) {
    const scroller = this.scroller();
    if (!scroller) {
      return;
    }
    const kind = this.snapshot.updateKind;
    const firstSnapshot = !previousScroll;
    const shouldStickToBottom =
      firstSnapshot ||
      kind === "bottom" ||
      (kind === "live" && previousScroll?.atBottom) ||
      (!kind && previousScroll?.atBottom);
    if (shouldStickToBottom) {
      this.followBottom(scroller, previousScroll?.scrollTop ?? null);
      return;
    }
    if (kind === "prepend" && previousScroll) {
      if (this.restoreAnchor(scroller, previousScroll)) {
        return;
      }
      this.placeScroll(
        scroller,
        Math.min(
          previousScroll.scrollTop +
            (scroller.scrollHeight - previousScroll.scrollHeight),
          maxScrollTop(scroller),
        ),
      );
      return;
    }
    if (this.restoreAnchor(scroller, previousScroll)) {
      return;
    }
    if (previousScroll) {
      this.placeScroll(
        scroller,
        Math.min(previousScroll.scrollTop, maxScrollTop(scroller)),
      );
    }
  }

  // Keeps a reader at the bottom there, at once. A conversation that got
  // shorter has sent the scroll back from where it stood before the change:
  // the lengthening a slide under way was showing is gone, so it ends there.
  private followBottom(scroller: HTMLElement, before: number | null) {
    if (before !== null && before - scroller.scrollTop >= 1) {
      this.finishSlides();
    }
    this.placeScroll(scroller, maxScrollTop(scroller), true);
  }

  private placeScroll(scroller: HTMLElement, top: number, end = false) {
    scroller.scrollTop = top;
    this.placedEndTop = end ? scroller.scrollTop : null;
  }

  // Whether the scroll still stands where the conversation put its end. What
  // it shows can grow below before the conversation follows: Markdown drawn,
  // an entry opened, a scrollport shown again. Until the reader scrolls, the
  // conversation is still following its end, wherever that has moved.
  private atPlacedEnd(scrollTop: number) {
    return (
      this.placedEndTop !== null && Math.abs(scrollTop - this.placedEndTop) < 1
    );
  }

  // The content the scroll moved past since `from` slides up into place over
  // the time added text takes to fade in, so the view follows without
  // jumping. The column clips the sliding contents, so a slide never
  // lengthens the scroll and the bottom stays where the scroll is.
  private slideUpFrom(from: number) {
    const scroller = this.scroller();
    const column = this.column.value;
    const flow = this.flow.value;
    const moved = scroller ? scroller.scrollTop - from : 0;
    if (
      moved <= 0 ||
      !column ||
      !flow ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    column.toggleAttribute("data-sliding", true);
    const settle = () => {
      if (!flow.getAnimations().length) {
        column.removeAttribute("data-sliding");
      }
    };
    flow
      .animate(
        [
          { transform: `translateY(${moved}px)` },
          { transform: "translateY(0)" },
        ],
        { duration: ARRIVING_MS, easing: "ease-out", composite: "add" },
      )
      .finished.then(settle, settle);
  }

  // A reader who takes hold of the conversation finds it where it already is.
  // Passive, so the browser scrolls without waiting for it.
  private readonly takeHold = {
    handleEvent: () => this.finishSlides(),
    passive: true,
  };

  private finishSlides() {
    for (const slide of this.flow.value?.getAnimations() ?? []) {
      slide.finish();
    }
  }

  private restoreAnchor(
    scroller: HTMLElement,
    previousScroll: ScrollSnapshot | null,
  ) {
    if (
      !previousScroll?.anchorEventId ||
      previousScroll.anchorOffset === null ||
      !Number.isFinite(previousScroll.anchorOffset)
    ) {
      return false;
    }
    const anchor =
      this.eventEntries().find(
        (event) => event.dataset.eventId === previousScroll.anchorEventId,
      ) ?? this.runGroupEntryHolding(previousScroll.anchorEventId);
    if (!anchor) {
      return false;
    }
    const currentOffset =
      anchor.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    this.placeScroll(
      scroller,
      Math.min(
        Math.max(
          0,
          scroller.scrollTop + currentOffset - previousScroll.anchorOffset,
        ),
        maxScrollTop(scroller),
      ),
    );
    return true;
  }

  // The entry a reader was anchored on may have folded into a group since;
  // the group's entry then stands where the reader was looking.
  private runGroupEntryHolding(eventId: string) {
    const holding = this.shownEntries.find(
      (entry) =>
        entry.kind === "run-group" &&
        (
          this.parts.get(`run-group:${entry.identity}`) as
            | CaffoldTaskRunGroup
            | undefined
        )?.holdsEvent(eventId),
    );
    return holding
      ? ((this.parts.get(`entry:${holding.identity}`) as HTMLElement) ?? null)
      : null;
  }

  // The drawn entries that stand for an event, in their order.
  private eventEntries() {
    return Array.from(this.list.value?.children ?? []).filter(
      (entry): entry is HTMLElement =>
        entry instanceof HTMLElement && Boolean(entry.dataset.eventId),
    );
  }

  private holdDisclosureAnchor(
    target: DisclosureTarget,
    anchorTop: number | null,
    owner: Element,
  ) {
    const scroller = this.scroller();
    const threadId = this.snapshot.threadId;
    if (
      !scroller ||
      !threadId ||
      !containsAcrossShadowRoots(scroller, owner) ||
      anchorTop === null ||
      !Number.isFinite(anchorTop)
    ) {
      return;
    }
    this.pendingDisclosureAnchorByThread.set(threadId, {
      ...target,
      offset: anchorTop - scroller.getBoundingClientRect().top,
    });
    window.requestAnimationFrame(() => {
      if (
        this.snapshot.threadId === threadId &&
        this.restorePendingDisclosureAnchor(this.scroller(), threadId)
      ) {
        this.rememberScroll(threadId);
      }
    });
  }

  private restorePendingDisclosureAnchor(
    scroller: HTMLElement | null,
    threadId: string,
  ) {
    const pending = this.pendingDisclosureAnchorByThread.get(threadId);
    if (!scroller || !pending) {
      return false;
    }
    const disclosure = disclosureState(scroller, pending);
    if (!disclosure) {
      this.pendingDisclosureAnchorByThread.delete(threadId);
      return false;
    }
    if (disclosure.open !== pending.open) {
      return false;
    }
    if (disclosure.top === null || !Number.isFinite(disclosure.top)) {
      this.pendingDisclosureAnchorByThread.delete(threadId);
      return false;
    }
    const currentOffset = disclosure.top - scroller.getBoundingClientRect().top;
    this.placeScroll(
      scroller,
      Math.min(
        Math.max(0, scroller.scrollTop + currentOffset - pending.offset),
        maxScrollTop(scroller),
      ),
    );
    this.pendingDisclosureAnchorByThread.delete(threadId);
    return true;
  }

  private hasPendingMarkdownRender() {
    const list = this.conversationList();
    return Boolean(
      list &&
        componentsNamed(list, "caffold-task-markdown").some(
          (markdown) => markdown.dataset.renderState === "loading",
        ),
    );
  }

  private bindResizeObserver() {
    this.disconnectResizeObserver();
    const scroller = this.scroller();
    const column = this.column.value;
    const threadId = this.snapshot.threadId;
    if (
      !this.active ||
      !scroller ||
      !column ||
      !threadId ||
      typeof ResizeObserver === "undefined"
    ) {
      return;
    }
    this.resizeObserver = new ResizeObserver(() => {
      if (this.scroller() !== scroller) {
        return;
      }
      const pendingMarkdownScroll =
        this.pendingMarkdownScrollByThread.get(threadId);
      const previousScroll =
        pendingMarkdownScroll ?? this.scrollByThread.get(threadId);
      if (!previousScroll) {
        return;
      }
      if (this.restorePendingDisclosureAnchor(scroller, threadId)) {
        // A user-controlled disclosure owns this one layout change.
      } else if (previousScroll.atBottom) {
        this.followBottom(scroller, previousScroll.scrollTop);
      } else {
        this.restoreAnchor(scroller, previousScroll);
      }
      if (!pendingMarkdownScroll) {
        this.rememberScroll(threadId);
      }
    });
    this.resizeObserver.observe(column);
  }

  private disconnectResizeObserver() {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }
}

// Whether the disclosure a pending anchor names is open, and where its summary
// stands, or `null` once it is gone.
function disclosureState(scroller: HTMLElement, pending: DisclosureAnchor) {
  if (pending.owner === "work-details") {
    const owner = componentsNamed(scroller, "caffold-task-work-details").find(
      (entry) => entry.identity === pending.identity,
    );
    return owner
      ? {
          open: owner.disclosureOpen(pending.key),
          top: owner.disclosureAnchorTop(pending.key),
        }
      : null;
  }
  if (pending.owner === "command") {
    const owner = componentsNamed(scroller, "caffold-task-command").find(
      (entry) => entry.commandKey === pending.commandKey,
    );
    return owner
      ? { open: owner.disclosureOpen(), top: owner.disclosureAnchorTop() }
      : null;
  }
  if (pending.owner === "run-group") {
    const owner = componentsNamed(scroller, "caffold-task-run-group").find(
      (entry) => entry.identity === pending.identity,
    );
    return owner
      ? { open: owner.disclosureOpen(), top: owner.disclosureAnchorTop() }
      : null;
  }
  const disclosure = [
    ...scroller.querySelectorAll<HTMLDetailsElement>(
      "details[data-disclosure-key]",
    ),
  ].find((entry) => entry.dataset.disclosureKey === pending.key);
  return disclosure
    ? {
        open: disclosure.open,
        top:
          disclosure.querySelector(":scope > summary")?.getBoundingClientRect()
            .top ?? null,
      }
    : null;
}

// The conversation's components below `root`, in that root and in their own.
function componentsBelow(root: ParentNode): LitElement[] {
  return [
    ...root.querySelectorAll<LitElement>(CONVERSATION_COMPONENTS),
  ].flatMap((component) => [
    component,
    ...(component.shadowRoot ? componentsBelow(component.shadowRoot) : []),
  ]);
}

function componentsNamed<K extends keyof HTMLElementTagNameMap>(
  root: ParentNode,
  name: K,
) {
  return componentsBelow(root).filter(
    (component): component is LitElement & HTMLElementTagNameMap[K] =>
      component.localName === name,
  );
}

// The name an entry's keyboard and scroll actions are known by.
function observedTime(time: string) {
  return time ? html`<time>${time}</time>` : nothing;
}

// The roots that are drawn.
function present(roots: Array<Element | null | undefined>) {
  return roots.filter((root): root is Element => root != null);
}

function isScrolledToBottom(element: HTMLElement) {
  return maxScrollTop(element) - element.scrollTop <= 8;
}

function maxScrollTop(element: HTMLElement) {
  return Math.max(0, element.scrollHeight - element.clientHeight);
}

function sameConversationSnapshot(
  left: ConversationSnapshot,
  right: ConversationSnapshot,
) {
  return (
    left.threadId === right.threadId &&
    left.task === right.task &&
    left.events.length === right.events.length &&
    left.events.every((event, index) => event === right.events[index]) &&
    left.eventsPage.nextCursor === right.eventsPage.nextCursor &&
    left.loadingOlder === right.loadingOlder &&
    left.detailError === right.detailError &&
    left.historyError === right.historyError &&
    left.transportState === right.transportState
  );
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-conversation": CaffoldTaskConversation;
  }

  interface HTMLElementEventMap {
    "caffold:task-conversation-intent": CustomEvent<ConversationIntent>;
  }
}
