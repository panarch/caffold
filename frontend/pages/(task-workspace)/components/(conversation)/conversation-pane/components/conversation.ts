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
import type { Task, TaskDetail, TaskEvent } from "#app/api.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import {
  isTaskTransportStale,
  type TaskTransportState,
} from "#app/pages/(task-workspace)/runtime-state.js";
import {
  dedupeCanonicalEvents,
  eventIdentityKey,
  pendingApprovals,
} from "#app/pages/(task-workspace)/task-events.js";
import {
  emptyScrollSurfaceScope,
  mergeScrollSurfaceScopes,
  type ScrollSurfacePull,
  ScrollSurfaces,
} from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { copy } from "./conversation.locale.js";
import "./conversation/components/active-turn.js";
import "./conversation/components/agent-message-dialog.js";
import type { CaffoldAgentMessageDialog } from "./conversation/components/agent-message-dialog.js";
import "./conversation/components/approval.js";
import type {
  ApprovalIntentDetail,
  CaffoldApproval,
} from "./conversation/components/approval.js";
import "./conversation/components/assistant-message.js";
import type { SuggestedPromptIntentDetail } from "./conversation/components/assistant-message.js";
import "./conversation/components/changed-files.js";
import {
  CaffoldCommand,
  type CommandIntentDetail,
} from "./conversation/components/command.js";
import "./conversation/components/command-dialog.js";
import type { CaffoldCommandDialog } from "./conversation/components/command-dialog.js";
import "./conversation/components/event-capsule.js";
import {
  CaffoldRunGroup,
  type RunGroupDisclosureIntentDetail,
} from "./conversation/components/run-group.js";
import "./conversation/components/markdown-preview-dialog.js";
import type { CaffoldMarkdownPreviewDialog } from "./conversation/components/markdown-preview-dialog.js";
import "./conversation/components/mermaid-preview-dialog.js";
import type { CaffoldMermaidPreviewDialog } from "./conversation/components/mermaid-preview-dialog.js";
import "./conversation/components/message-attachments.js";
import "./conversation/components/older-history.js";
import type {
  CaffoldOlderHistory,
  OlderHistoryIntentDetail,
} from "./conversation/components/older-history.js";
import {
  CaffoldThinking,
  type ThinkingDisclosureIntentDetail,
} from "./conversation/components/thinking.js";
import {
  CaffoldToolCall,
  type ToolCallIntentDetail,
} from "./conversation/components/tool-call.js";
import "./conversation/components/tool-call-dialog.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { containsAcrossShadowRoots } from "#app/shadow-roots.js";
import { inlineIcon } from "#components/icons.js";
import type { CaffoldToolCallDialog } from "./conversation/components/tool-call-dialog.js";
import {
  type AgentMessageIntentDetail,
  CaffoldUserMessage,
  type UploadProgress,
} from "./conversation/components/user-message.js";
import {
  CaffoldWorkDetails,
  type WorkDetailsDisclosureIntentDetail,
} from "./conversation/components/work-details.js";
import {
  type AcknowledgedTurnEntry,
  type ConversationEntry,
  conversationEntries,
} from "./conversation/entries.js";
import {
  ConversationReadingPosition,
  type ConversationUpdateKind,
} from "./conversation/reading-position.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./conversation.css.js";

// What the Task screen hands the conversation: the Task, its events, how far
// its history has been read, and how the last change arrived. `updateKind`
// says where the reader should be after it: kept at the bottom, at the bottom
// only if they were there, kept in place above what was prepended, or where
// they were.
export interface ConversationSnapshot {
  taskId: string;
  task: Task | null;
  events: TaskEvent[];
  eventsPage: { nextCursor: string | null };
  loadingOlder: boolean;
  detailError: Error | null;
  historyError: Error | null;
  worktreeContinuation?: TaskDetail["worktreeContinuation"];
  transportState: TaskTransportState;
  updateKind: ConversationUpdateKind;
}

// What the conversation asks of the Task screen.
export type ConversationIntent =
  | { type: "retry-detail" }
  | { type: "approval"; approvalId: string; decision: string }
  | { type: "suggested-prompt"; prompt: string }
  | { type: "older-history"; retry?: boolean };

// A disclosure the person just toggled, and where its summary stood. Its
// owner opens or closes it after the click; the conversation then moves so the
// summary stays under the pointer.
type DisclosureTarget = { open: boolean } & (
  | { owner: "thinking"; row: DrawnRef<Element> }
  | { owner: "work-details"; identity: string; key: string }
  | { owner: "run-group"; identity: string }
  | { owner: "acknowledged-turn"; toggle: DrawnRef<Element> }
);

// The transcript components whose rendered sizes determine the reader's place.
const CONVERSATION_COMPONENTS = [
  "caffold-loading-text",
  "caffold-active-turn",
  "caffold-approval",
  "caffold-assistant-message",
  "caffold-copy-value",
  "caffold-assistant-message-suggested-prompts",
  "caffold-changed-files",
  "caffold-command",
  "caffold-event-capsule",
  "caffold-run-group",
  "caffold-markdown",
  "caffold-code-block",
  "caffold-message-attachments",
  "caffold-older-history",
  "caffold-thinking",
  "caffold-tool-call",
  "caffold-user-message",
  "caffold-work-details",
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
 * Draws the Task's transcript and handles intents from its entries and dialogs.
 * Reading position measures both sides of the synchronous transcript update.
 */
@customElement("caffold-conversation")
export class CaffoldConversation extends CaffoldElement {
  static override styles = [
    scopedStyle(actionIcon, ".task-action-icon"),
    scopedStyle(buttonStyle, ".task-secondary-button"),
    styles,
  ];

  snapshot: ConversationSnapshot = {
    taskId: "",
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
  // Which Thinking disclosures each Task's reader left open or closed.
  private readonly thinkingChoices = new Map<string, Map<string, boolean>>();
  // The acknowledged turns the reader opened, by entry identity.
  private readonly openAcknowledgedTurns = new Set<string>();
  // How far a message's files have gone up. It is kept here to hand to a
  // message drawn anew, as when its Task is opened again mid-upload.
  private uploadProgressByEvent = new Map<string, UploadProgress>();
  // The entries last drawn, which the keyboard modes read their parts by.
  private shownEntries: ConversationEntry[] = [];

  private readonly scrollerElement = new DrawnRef<HTMLDivElement>(this);
  private readonly column = new DrawnRef<HTMLDivElement>(this);
  private readonly history = new DrawnRef<HTMLDivElement>(this);
  private readonly list = new DrawnRef<HTMLOListElement>(this);
  private readonly commandDialog = new DrawnRef<CaffoldCommandDialog>(this);
  private readonly toolCallDialog = new DrawnRef<CaffoldToolCallDialog>(this);
  private readonly agentMessageDialog = new DrawnRef<CaffoldAgentMessageDialog>(
    this,
  );
  private readonly markdownPreviewDialog =
    new DrawnRef<CaffoldMarkdownPreviewDialog>(this);
  private readonly mermaidPreviewDialog =
    new DrawnRef<CaffoldMermaidPreviewDialog>(this);
  private readonly olderHistoryElement = new DrawnRef<CaffoldOlderHistory>(
    this,
  );
  // Each entry's parts, by what they are and the entry's identity.
  private readonly parts = new DrawnRefs<Element>(this);
  private readonly acknowledgedChevrons = new DrawnRefs<HTMLElement>(this);
  private readonly approvals = new DrawnRefs<CaffoldApproval>(this);
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollerElement.value, this.history.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly readingPosition = new ConversationReadingPosition({
    surface: () => {
      const scroller = this.scrollerElement.value;
      const column = this.column.value;
      const list = this.list.value;
      return scroller && column && list ? { scroller, column, list } : null;
    },
    groupHolding: (eventId) => this.entryHolding(eventId),
    markdownLoading: () => this.hasPendingMarkdownRender(),
  });

  override connectedCallback() {
    super.connectedCallback();
    this.active = true;
    this.draw(null);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.dismissDialogs();
    this.readingPosition.suspend();
    this.active = false;
  }

  setSnapshot(snapshot: Partial<ConversationSnapshot> = {}) {
    const previousSnapshot = this.snapshot;
    const previousTaskId = previousSnapshot.taskId;
    const nextSnapshot: ConversationSnapshot = {
      ...previousSnapshot,
      ...snapshot,
      taskId: snapshot.taskId ?? "",
      task: snapshot.task ?? null,
      events: [...(snapshot.events ?? [])],
      eventsPage: snapshot.eventsPage ?? { nextCursor: null },
      loadingOlder: Boolean(snapshot.loadingOlder),
      detailError: snapshot.detailError ?? null,
      historyError: snapshot.historyError ?? null,
      worktreeContinuation: snapshot.worktreeContinuation ?? null,
      transportState: snapshot.transportState ?? "idle",
      updateKind: snapshot.updateKind ?? null,
    };

    if (sameConversationSnapshot(previousSnapshot, nextSnapshot)) {
      this.snapshot = {
        ...previousSnapshot,
        updateKind: nextSnapshot.updateKind,
      };
      if (nextSnapshot.updateKind === "bottom") {
        this.readingPosition.toBottom();
      }
      return false;
    }

    if (previousTaskId !== nextSnapshot.taskId || !nextSnapshot.task) {
      this.dismissDialogs();
    }
    this.snapshot = nextSnapshot;
    this.draw(nextSnapshot.updateKind);
    this.commandDialog.value?.follow(nextSnapshot.events);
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
    card.setError(error);
    this.draw(null);
  }

  setActive(active: boolean) {
    const nextActive = Boolean(active);
    if (this.active === nextActive) {
      return;
    }
    if (!nextActive) {
      this.dismissDialogs();
      this.readingPosition.suspend();
      this.active = false;
      this.drawNow();
      return;
    }
    this.active = true;
    this.draw(null);
  }

  reconcileViewportResize() {
    this.readingPosition.viewportResized();
  }

  hasScrollSnapshot(taskId: string) {
    return this.readingPosition.hasPlace(taskId);
  }

  override render() {
    const { taskId } = this.snapshot;
    return html`
      ${this.renderTranscript()}
      <caffold-command-dialog
        ${drawn(this.commandDialog)} .taskId=${taskId}
      ></caffold-command-dialog>
      <caffold-tool-call-dialog
        ${drawn(this.toolCallDialog)} .taskId=${taskId}
      ></caffold-tool-call-dialog>
      <caffold-agent-message-dialog
        ${drawn(this.agentMessageDialog)} .taskId=${taskId}
      ></caffold-agent-message-dialog>
      <caffold-markdown-preview-dialog
        ${drawn(this.markdownPreviewDialog)} .taskId=${taskId}
      ></caffold-markdown-preview-dialog>
      <caffold-mermaid-preview-dialog
        ${drawn(this.mermaidPreviewDialog)} .taskId=${taskId}
      ></caffold-mermaid-preview-dialog>
    `;
  }

  private renderTranscript() {
    const { task } = this.snapshot;
    if (!task) {
      return nothing;
    }
    const controlsDisabled = isTaskTransportStale(this.snapshot.transportState);
    const { entries: folded, activeTurn } = conversationEntries(
      this.snapshot.events,
      task,
      pendingApprovals(this.snapshot.events),
      { controlsDisabled },
    );
    const entries = folded.flatMap((entry) =>
      entry.kind === "acknowledged-turn" &&
      this.openAcknowledgedTurns.has(entry.identity)
        ? [entry, ...entry.entries]
        : [entry],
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
        @caffold:approval-intent=${this.sendApproval}
        @caffold:suggested-prompt-intent=${this.sendSuggestedPrompt}
        @caffold:older-history-intent=${this.requestOlderHistory}
        @caffold:command-intent=${this.openCommandOutput}
        @caffold:tool-call-intent=${this.openToolCallDetails}
        @caffold:agent-message-intent=${this.openAgentMessage}
        @caffold:markdown-preview-intent=${this.previewMarkdown}
        @caffold:mermaid-preview-intent=${this.previewMermaid}
        @caffold:thinking-disclosure-intent=${this.rememberThinking}
        @caffold:run-group-disclosure-intent=${this.holdGroupAnchor}
        @caffold:work-details-disclosure-intent=${this.holdWorkAnchor}
        @caffold:markdown-rendered=${this.handleMarkdownRendered}
      >
        <div ${drawn(this.column)} class="task-conversation-column">
          ${this.renderHistory(entries, controlsDisabled)}
          ${keyed(
            activeTurn?.identity ?? null,
            html`<caffold-active-turn
              class="task-turn-active"
              ?inert=${!activeTurn}
              data-active-turn-started-ms=${activeTurn?.startedMs ?? nothing}
              data-turn-id=${activeTurn?.turnId ?? nothing}
              data-conversation-entry-key=${activeTurn?.identity ?? nothing}
              .startedMs=${activeTurn?.startedMs ?? null}
              .state=${activeTurn?.state ?? ""}
              .active=${this.active && Boolean(activeTurn)}
            ></caffold-active-turn>`,
          )}
        </div>
      </div>
    `;
  }

  private renderHistory(
    entries: ConversationEntry[],
    controlsDisabled: boolean,
  ) {
    const { taskId, historyError, detailError, worktreeContinuation } =
      this.snapshot;
    return html`
      <div ${drawn(this.history)} class="task-conversation-history">
        <div class="task-conversation-notices">${
          detailError
            ? html`<div
                class="task-detail-load-error task-detail-load-error-inline"
                role="alert"
              >
                <p>${message(copy.taskDetailsCouldNotBeRefreshed)}</p>
                <p class="task-load-error-message">${detailError.message}</p>
                <button
                  ${this.hints.button({
                    id: "retry-detail",
                    label: message(copy.retry),
                    action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                  })}
                  type="button"
                  class="task-secondary-button"
                  data-task-action="retry-task-detail"
                  data-conversation-action="retry-detail"
                  @click=${this.retryDetail}
                >${inlineIcon("RefreshCw", "", "task-action-icon")}${message(copy.retry)}</button>
              </div>`
            : nothing
        }${
          worktreeContinuation?.status === "failed"
            ? html`<div class="task-detail-load-error task-detail-load-error-inline" role="alert">
                <p>${message(copy.worktreeFollowUpFailed)}</p>
                <p class="task-load-error-message">${worktreeContinuation.message}</p>
              </div>`
            : worktreeContinuation?.status === "pending"
              ? html`<p class="task-continuation-status" role="status">${message(copy.startingWorktreeFollowUp)}</p>`
              : nothing
        }</div>
        <caffold-older-history
          ${drawn(this.olderHistoryElement)}
          .taskId=${taskId}
          .hasOlder=${Boolean(this.snapshot.eventsPage.nextCursor)}
          .loading=${this.snapshot.loadingOlder}
          .error=${historyError?.message ?? null}
          .active=${this.active}
        ></caffold-older-history>
        <ol
          ${drawn(this.list)}
          class="task-conversation"
          @animationend=${this.finishRowArrival}
          @animationcancel=${this.finishRowArrival}
          aria-label=${message(copy.taskConversation)}
        >${keyed(
          taskId,
          repeat(
            entries,
            (entry) => entry.identity,
            (entry) => this.entryTemplate(entry, controlsDisabled),
          ),
        )}</ol>
      </div>
    `;
  }

  keyboardNavigationContexts() {
    if (!this.active || !this.snapshot.task) return [];
    return mergeKeyboardNavigationContexts(
      this.commandDialog.value?.keyboardNavigationContexts() ?? [],
      this.toolCallDialog.value?.keyboardNavigationContexts() ?? [],
      this.agentMessageDialog.value?.keyboardNavigationContexts() ?? [],
      this.markdownPreviewDialog.value?.keyboardNavigationContexts() ?? [],
      this.mermaidPreviewDialog.value?.keyboardNavigationContexts() ?? [],
    );
  }

  actionHintScope({
    scopeId = "",
    clipRoots = [],
    ...pull
  }: ActionHintPull = {}) {
    const target = scopeId || `task:${this.snapshot.taskId}:conversation`;
    const own = this.hints.scope({ ...pull, scopeId: target, clipRoots });
    if (!this.active || !this.snapshot.task) {
      return emptyActionHintScope();
    }
    const historyRoots = [this, this.scrollerElement.value, this.history.value];
    const partClipRoots = present([
      ...historyRoots,
      this.list.value,
      ...clipRoots,
    ]);
    return mergeActionHintScopes(
      own,
      this.olderHistoryElement.value?.actionHintScope({
        scopeId: `${target}:older-history`,
        clipRoots: present([...historyRoots, ...clipRoots]),
      }),
      ...this.shownEntries.flatMap((entry) =>
        this.entryParts(entry).map(({ kind, part }) =>
          part.actionHintScope({
            scopeId: `${target}:${kind}:${entry.identity}`,
            clipRoots: partClipRoots,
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
    const target = scopeId || `task:${this.snapshot.taskId}:conversation`;
    const own = this.surfaces.scope({
      ...pull,
      scopeId: target,
      label: message(copy.conversation),
      clipRoots,
    });
    if (!this.active || !this.snapshot.task) {
      return emptyScrollSurfaceScope();
    }
    const partClipRoots = present([
      this,
      this.scrollerElement.value,
      this.history.value,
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
    const { taskId, task } = this.snapshot;
    // The workspace root has an empty logical path. Only null means unknown.
    const taskRoot = task?.worktree?.rootPath ?? task?.cwdPath ?? null;
    switch (entry.kind) {
      case "status":
        return html`<li
          class="task-event task-event-status"
          data-event-id=${entry.eventId || nothing}
          data-event-type=${entry.eventType}
        >
          <caffold-event-capsule
            .event=${entry.event}
          ></caffold-event-capsule>
        </li>`;
      case "user-message":
        return html`<li
          class="task-event task-message"
          data-event-id=${entry.eventId || nothing}
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
          data-message-role="user"
        >
          <caffold-user-message
            .taskRoot=${taskRoot}
            .imagesActive=${this.active}
            ${drawn(this.parts.of(`message:${entry.identity}`))}
            .text=${entry.text}
            .attachments=${entry.attachments}
            .deliveryState=${entry.deliveryState}
            .time=${entry.time}
            .sentByAgent=${entry.sentByAgent}
            .taskId=${entry.taskId}
            .fileLinks=${entry.fileLinks}
            .uploadLines=${entry.uploadLines}
            .uploadProgress=${
              this.uploadProgressByEvent.get(entry.eventId) ?? null
            }
          ></caffold-user-message>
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
          <caffold-message-attachments
            ${drawn(this.parts.of(`attachments:${entry.identity}`))}
            .attachments=${entry.attachments}
          ></caffold-message-attachments>
        </li>`;
      case "assistant-message":
        return html`<li
          class="task-event task-assistant-message"
          data-event-id=${entry.eventId || nothing}
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
        >
          <caffold-assistant-message
            .taskRoot=${taskRoot}
            .imagesActive=${this.active}
            ${drawn(this.parts.of(`message:${entry.identity}`))}
            .event=${entry.event}
            .phase=${entry.phase}
            .turnCompletedMs=${entry.turnCompletedMs}
            .controlsDisabled=${controlsDisabled}
          ></caffold-assistant-message>
        </li>`;
      case "thinking":
        return html`<li
          class="task-event task-thinking"
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
        >
          <caffold-thinking
            .taskRoot=${taskRoot}
            .imagesActive=${this.active}
            ${drawn(this.parts.of(`thinking:${entry.identity}`))}
            .entry=${entry}
            .chosenOpen=${this.thinkingChoices.get(taskId)?.get(entry.disclosureKey)}
          ></caffold-thinking>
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
              label: () =>
                entry.label
                  ? message(copy.labelOutput, { label: entry.label })
                  : message(copy.toolOutput),
              axes: ["horizontal"],
              clipRoots: () => [this, this.history.value, this.list.value],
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
          <caffold-tool-call
            ${drawn(this.parts.of(`tool-call:${entry.identity}`))}
            .event=${entry.event}
          ></caffold-tool-call>
        </li>`;
      case "command":
        return html`<li
          class="task-event task-command"
          data-event-id=${entry.eventId || nothing}
          data-conversation-entry-key=${entry.identity}
          data-event-type=${entry.eventType}
        >
          <caffold-command
            ${drawn(this.parts.of(`command:${entry.identity}`))}
            .event=${entry.event}
          ></caffold-command>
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
          <caffold-run-group
            ${drawn(this.parts.of(`run-group:${entry.identity}`))}
            .identity=${entry.identity}
            .runKind=${entry.runKind}
            .events=${entry.events}
          ></caffold-run-group>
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
              <strong>${message(copy.filesChanged)}</strong>
              ${observedTime(entry.time)}
            </header>
            <p>${entry.summary}</p>
            <caffold-changed-files
              .files=${entry.files}
            ></caffold-changed-files>
          </article>
        </li>`;
      case "turn-work":
        return html`<li
          class="task-event task-turn-work"
          data-turn-id=${entry.turnId}
          data-conversation-entry-key=${entry.identity}
        >
          <caffold-work-details
            .taskRoot=${taskRoot}
            .imagesActive=${this.active}
            ${drawn(this.parts.of(`work-details:${entry.identity}`))}
            .identity=${entry.identity}
            .label=${entry.label}
            .events=${entry.events}
            .filePathPresentationBase=${entry.filePathPresentationBase}
          ></caffold-work-details>
        </li>`;
      case "approvals":
        return html`<li
          class="task-event task-approval-flow"
          data-conversation-entry-key=${entry.identity}
        >
          <section
            class="task-approvals"
            aria-label=${message(copy.pendingApprovals)}
          >${repeat(
            entry.requests,
            (request) => request.approvalId ?? "",
            (request) => html`<caffold-approval
              ${drawn(this.approvals.of(request.approvalId ?? ""))}
              data-approval-id=${request.approvalId ?? ""}
              .taskId=${taskId}
              .request=${request}
              .disabled=${controlsDisabled}
              .active=${this.active}
            ></caffold-approval>`,
          )}</section>
        </li>`;
      case "acknowledged-turn": {
        const open = this.openAcknowledgedTurns.has(entry.identity);
        const title = acknowledgedTurnTitle(entry.prompt);
        return html`<li
          ${drawn(this.parts.of(`entry:${entry.identity}`))}
          class="task-event task-acknowledged-turn"
          data-turn-id=${entry.turnId}
          data-conversation-entry-key=${entry.identity}
        >
          <button
            ${drawn(this.parts.of(`acknowledged-turn:${entry.identity}`))}
            ${this.hints.disclosure({
              id: `acknowledged-turn:${encodeURIComponent(entry.identity)}`,
              label: `${message(open ? copy.collapse : copy.expand)} ${title}`,
              action: ACTION_HINT_ACTION.DISCLOSURE_TOGGLE,
              anchor: () => this.acknowledgedChevrons.get(entry.identity),
              badgeAt: "center",
            })}
            type="button"
            class="task-acknowledged-turn-toggle"
            aria-expanded=${open ? "true" : "false"}
            data-acknowledged-turn=${entry.identity}
            @click=${this.toggleAcknowledgedTurn}
          >
            <span
              ${drawn(this.acknowledgedChevrons.of(entry.identity))}
              class="task-acknowledged-turn-chevron"
              aria-hidden="true"
            >${inlineIcon(
              open ? "ChevronDown" : "ChevronRight",
              "",
              "task-acknowledged-turn-chevron-icon",
            )}</span>
            <span class="task-acknowledged-turn-title">${title}</span>
            ${observedTime(entry.prompt.time)}
          </button>
        </li>`;
      }
    }
  }

  private draw(kind: ConversationUpdateKind) {
    const taskId =
      this.isConnected && this.active && this.snapshot.task
        ? this.snapshot.taskId
        : null;
    this.readingPosition.redraw(taskId, kind, (followingLive) => {
      const previous = this.shownEntries;
      this.drawNow();
      if (followingLive) this.revealAppendedRows(previous);
    });
  }

  // Only a suffix of the same chronological entries is an arrival. A page
  // replacement, a reorder or a fold also creates rows but opens them in place.
  private revealAppendedRows(previous: ConversationEntry[]) {
    const list = this.list.value;
    if (
      !list ||
      this.shownEntries.length <= previous.length ||
      !previous.every(
        (entry, index) => entry.identity === this.shownEntries[index].identity,
      ) ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    for (let index = previous.length; index < list.children.length; index++) {
      list.children[index].setAttribute("data-arriving-row", "");
    }
  }

  private finishRowArrival(event: AnimationEvent) {
    if (
      event.target instanceof Element &&
      event.animationName.startsWith("conversation-row-")
    ) {
      event.target.removeAttribute("data-arriving-row");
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

  private rememberThinking(event: CustomEvent<ThinkingDisclosureIntentDetail>) {
    const owner = event.composedPath()[0];
    if (!(owner instanceof CaffoldThinking)) return;
    const entry = owner.entry;
    const taskId = this.snapshot.taskId;
    if (!taskId || !entry?.disclosureKey) return;
    const row = this.parts.of(`thinking:${entry.identity}`);
    if (row.value !== owner) return;
    event.stopPropagation();

    const { open } = event.detail;
    this.holdDisclosureAnchor(
      { owner: "thinking", row, open },
      owner.disclosureAnchorTop(),
      owner,
    );

    let choices = this.thinkingChoices.get(taskId);
    if (!choices) {
      choices = new Map();
      this.thinkingChoices.set(taskId, choices);
    }
    choices.set(entry.disclosureKey, open);
  }

  // Opening an acknowledged turn draws its rows after it in place, so the held
  // toggle, not the place read before drawing, decides where the reader stays.
  private toggleAcknowledgedTurn(event: Event) {
    const toggle = event.currentTarget;
    if (!(toggle instanceof HTMLElement)) return;
    const identity = toggle.dataset.acknowledgedTurn ?? "";
    const open = !this.openAcknowledgedTurns.has(identity);

    this.holdDisclosureAnchor(
      {
        owner: "acknowledged-turn",
        toggle: this.parts.of(`acknowledged-turn:${identity}`),
        open,
      },
      toggle.getBoundingClientRect().top,
      toggle,
    );

    if (open) {
      this.openAcknowledgedTurns.add(identity);
    } else {
      this.openAcknowledgedTurns.delete(identity);
    }
    this.drawNow();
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
    const { taskId, approvalId, decision } = event.detail;
    if (
      !this.active ||
      isTaskTransportStale(this.snapshot.transportState) ||
      taskId !== this.snapshot.taskId ||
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
    const { taskId, prompt } = event.detail;
    if (
      !this.active ||
      isTaskTransportStale(this.snapshot.transportState) ||
      taskId !== this.snapshot.taskId ||
      !prompt.trim()
    ) {
      return;
    }
    this.dispatchIntent({ type: "suggested-prompt", prompt });
  }

  private requestOlderHistory(event: CustomEvent<OlderHistoryIntentDetail>) {
    if (
      event.target !== this.olderHistory() ||
      event.detail.taskId !== this.snapshot.taskId ||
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
      !(owner instanceof CaffoldCommand) ||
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
      this.commandDialog.value?.openCommand(command, event.detail.opener);
    }
  }

  private openToolCallDetails(event: CustomEvent<ToolCallIntentDetail>) {
    // The element that sent it: a tool call in Work details' root reaches this
    // root with Work details as its target.
    const owner = event.composedPath()[0];
    if (
      !(owner instanceof CaffoldToolCall) ||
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
      this.toolCallDialog.value?.openToolCall(toolCall, event.detail.opener);
    }
  }

  private openAgentMessage(event: CustomEvent<AgentMessageIntentDetail>) {
    // The element that sent it: a message in Work details' root reaches this
    // root with Work details as its target.
    const owner = event.composedPath()[0];
    if (
      !(owner instanceof CaffoldUserMessage) ||
      !containsAcrossShadowRoots(this, owner)
    ) {
      return;
    }
    event.stopPropagation();
    if (event.detail.type === "agent-message-details") {
      this.agentMessageDialog.value?.openAgentMessage(event.detail);
    }
  }

  private previewMarkdown(
    event: HTMLElementEventMap["caffold:markdown-preview-intent"],
  ) {
    event.stopPropagation();
    this.markdownPreviewDialog.value?.openMarkdown(event.detail);
  }

  private previewMermaid(
    event: HTMLElementEventMap["caffold:mermaid-preview-intent"],
  ) {
    event.stopPropagation();
    this.mermaidPreviewDialog.value?.openMermaid(event.detail);
  }

  private dismissDialogs() {
    this.commandDialog.value?.dismiss();
    this.toolCallDialog.value?.dismiss();
    this.agentMessageDialog.value?.dismiss();
    this.markdownPreviewDialog.value?.dismiss();
    this.mermaidPreviewDialog.value?.dismiss();
  }

  private holdGroupAnchor(event: CustomEvent<RunGroupDisclosureIntentDetail>) {
    const owner = event.composedPath()[0];
    if (
      !(owner instanceof CaffoldRunGroup) ||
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
      !(owner instanceof CaffoldWorkDetails) ||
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

  private handleMarkdownRendered(event: Event) {
    event.stopPropagation();
    this.readingPosition.markdownRendered();
  }

  private handleScroll() {
    this.readingPosition.scrolled();

    const scroller = this.scroller();
    if (
      !this.active ||
      !scroller?.clientHeight ||
      this.snapshot.loadingOlder ||
      this.snapshot.historyError ||
      !this.snapshot.eventsPage.nextCursor ||
      scroller.scrollHeight - scroller.clientHeight + scroller.scrollTop > 32
    ) {
      return;
    }
    this.dispatchIntent({ type: "older-history" });
  }

  private dispatchIntent(intent: ConversationIntent) {
    this.dispatchEvent(
      new CustomEvent<ConversationIntent>("caffold:conversation-intent", {
        bubbles: true,
        composed: true,
        detail: intent,
      }),
    );
  }

  // The entry a reader was anchored on may have folded into a group or an
  // acknowledged turn since; that entry then stands where the reader was
  // looking.
  private entryHolding(eventId: string) {
    const holding = this.shownEntries.find((entry) => {
      if (entry.kind === "acknowledged-turn") {
        return entry.entries.some(
          (inner) => "eventId" in inner && inner.eventId === eventId,
        );
      }
      return (
        entry.kind === "run-group" &&
        (
          this.parts.get(`run-group:${entry.identity}`) as
            | CaffoldRunGroup
            | undefined
        )?.holdsEvent(eventId)
      );
    });
    return holding
      ? ((this.parts.get(`entry:${holding.identity}`) as HTMLElement) ?? null)
      : null;
  }

  private holdDisclosureAnchor(
    target: DisclosureTarget,
    top: number | null,
    owner: Element,
  ) {
    const scroller = this.scroller();
    if (scroller && containsAcrossShadowRoots(scroller, owner)) {
      this.readingPosition.holdDisclosure(top, target.open, () =>
        disclosureState(scroller, target),
      );
    }
  }

  private hasPendingMarkdownRender() {
    const list = this.conversationList();
    return Boolean(
      list &&
        componentsNamed(list, "caffold-markdown").some(
          (markdown) => markdown.dataset.renderState === "loading",
        ),
    );
  }
}

// Whether the disclosure a pending anchor names is open, and where its summary
// stands, or `null` once it is gone.
function disclosureState(scroller: HTMLElement, pending: DisclosureTarget) {
  if (pending.owner === "work-details") {
    const owner = componentsNamed(scroller, "caffold-work-details").find(
      (entry) => entry.identity === pending.identity,
    );
    return owner
      ? {
          open: owner.disclosureOpen(pending.key),
          top: owner.disclosureAnchorTop(pending.key),
        }
      : null;
  }
  if (pending.owner === "run-group") {
    const owner = componentsNamed(scroller, "caffold-run-group").find(
      (entry) => entry.identity === pending.identity,
    );
    return owner
      ? { open: owner.disclosureOpen(), top: owner.disclosureAnchorTop() }
      : null;
  }
  if (pending.owner === "acknowledged-turn") {
    const toggle = pending.toggle.value;
    return toggle
      ? {
          open: toggle.getAttribute("aria-expanded") === "true",
          top: toggle.getBoundingClientRect().top,
        }
      : null;
  }
  const owner = pending.row.value;
  return owner instanceof CaffoldThinking
    ? { open: owner.disclosureOpen(), top: owner.disclosureAnchorTop() }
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

// The label an acknowledged turn's prompt carries in its message header; the
// opened turn names the sender as an unfolded one does.
function acknowledgedTurnTitle({
  sentByAgent,
}: AcknowledgedTurnEntry["prompt"]) {
  switch (sentByAgent.type) {
    case "task-turn-event":
      return message(copy.taskEvent);
    case "schedule-prompt":
      return message(copy.scheduledRequest);
    default:
      return message(copy.sentByAgent);
  }
}

// The name an entry's keyboard and scroll actions are known by.
function observedTime(time: string) {
  return time ? html`<time>${time}</time>` : nothing;
}

// The roots that are drawn.
function present(roots: Array<Element | null | undefined>) {
  return roots.filter((root): root is Element => root != null);
}

function sameConversationSnapshot(
  left: ConversationSnapshot,
  right: ConversationSnapshot,
) {
  return (
    left.taskId === right.taskId &&
    left.task === right.task &&
    left.events.length === right.events.length &&
    left.events.every((event, index) => event === right.events[index]) &&
    left.eventsPage.nextCursor === right.eventsPage.nextCursor &&
    left.loadingOlder === right.loadingOlder &&
    left.detailError === right.detailError &&
    left.historyError === right.historyError &&
    left.worktreeContinuation?.status === right.worktreeContinuation?.status &&
    (left.worktreeContinuation?.status !== "failed" ||
      (right.worktreeContinuation?.status === "failed" &&
        left.worktreeContinuation.message ===
          right.worktreeContinuation.message)) &&
    left.transportState === right.transportState
  );
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-conversation": CaffoldConversation;
  }

  interface HTMLElementEventMap {
    "caffold:conversation-intent": CustomEvent<ConversationIntent>;
  }
}
