import {
  getTask,
  interruptTask,
  markTaskSeen,
  resolveTaskApproval,
  type Task,
  type TaskDetail,
  type TaskResponseError,
  taskResponseError,
} from "#app/api.js";
import { localizedError } from "#app/localization.js";
import type {
  TaskEventMessage,
  TaskStateMessage,
  TaskSyncMessage,
} from "#app/pages/(task-workspace)/conversation-session.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import {
  isTaskActivelyWorking,
  isTaskTransportStale,
  PROMPT_SUBMISSION_STATE,
  promptSubmissionState,
  type TaskTransportState,
} from "#app/pages/(task-workspace)/runtime-state.js";
import {
  taskDetailId,
  taskIdOf,
} from "#app/pages/(task-workspace)/task-identity.js";
import type { ComposerSubmitDetail, SubmissionResult } from "../composer.js";
import type {
  CaffoldConversationPane,
  ConversationPaneIntent,
  ConversationUpdateKind,
  FollowUpComposerState,
} from "../conversation-pane.js";
import { projectionRevision, TaskConversations } from "./conversation.js";
import { HeldTurnChoices } from "./held-turn-choices.js";
import { ConversationHistory } from "./history.js";
import { PromptSubmissions } from "./prompt-submission.js";
import { copy } from "./state.locale.js";
import { TaskMetadataState } from "./task-metadata.js";
import { TurnInterrupt } from "./turn-interrupt.js";

// Each detail owns its connection and supplies the decisions specific to
// that page. Conversation changes use the same path for both kinds of page.
interface ConversationOwner {
  pane(): CaffoldConversationPane | undefined | null;
  draw(): void;
  acceptTask?(task: Task): boolean;
  received(detail: TaskDetail, error: unknown): void;
  reportAbsence(threadId: string, error: unknown): boolean;
  retry(): void;
  visible(): boolean;
  cwd(): string;
  transport(): TaskTransportState;
  detailError(): TaskResponseError | null;
  unavailableReason(): string;
  allowHandoff(): boolean;
}

/** Transcript, pagination and in-flight input for one retained pane. The
 * detail feeds it snapshots and events from its existing subscription. */
export class ConversationState {
  private selectedThreadId = "";
  constructor(private readonly owner: ConversationOwner) {}

  activate(threadId: string) {
    this.selectedThreadId = threadId;
    this.metadata.retainFor(threadId);
    this.history.activate(threadId);
  }

  beginRead(threadId: string) {
    this.initialConversationLoad = this.owner
      .pane()
      ?.hasScrollSnapshot(threadId)
      ? null
      : { threadId };
  }

  suspend() {
    this.history.deactivate();
  }

  leave() {
    this.history.deactivate();
    this.turnInterrupt.leave();
    this.approvalRequests.clear();
    this.initialConversationLoad = null;
  }

  disconnect() {
    this.heldTurnChoices.clear();
  }

  get waitingForHistory() {
    return (
      Boolean(this.metadata.current?.historyLoading) &&
      this.conversations.events(this.selectedThreadId).length === 0
    );
  }

  present(
    active: boolean,
    workspaceRoot: string,
    liveUpdates: WorkspaceLiveUpdates | null,
  ) {
    const shown = this.owner.visible();
    this.owner.pane()?.setSnapshot({
      active: active && shown,
      transcript: shown ? this.conversationSnapshot() : null,
      composer: this.followUpComposerState(),
      workspaceRoot,
      liveUpdates,
      submissionState: this.composerSubmissionState,
    });
    if (shown) this.conversationUpdateKind = null;
  }

  readonly metadata = new TaskMetadataState();
  private readonly heldTurnChoices = new HeldTurnChoices();
  private readonly conversations = new TaskConversations();
  private readonly seenRequestKeys = new Set<string>();
  private readonly history: ConversationHistory = new ConversationHistory({
    load: (threadId, cursor, options) =>
      getTask(threadId, cursor, options).catch((error) => {
        this.owner.reportAbsence(threadId, error);
        throw error;
      }),
    apply: (detail, { threadId, cursor }) =>
      this.applyOlderHistoryPage(threadId, detail, cursor),
    change: () => {
      if (this.applyingHistorySnapshot) {
        return;
      }
      this.conversationUpdateKind = "preserve";
      this.owner.draw();
    },
  });
  private applyingHistorySnapshot = false;
  private readonly turnInterrupt = new TurnInterrupt();
  // The latest unanswered decision for each approval during this Task visit.
  private readonly approvalRequests = new Map<string, Promise<TaskDetail>>();
  private conversationUpdateKind: ConversationUpdateKind = null;
  private initialConversationLoad: { threadId: string } | null = null;
  private readonly promptSubmissions = new PromptSubmissions(
    this.conversations,
    {
      progress: (eventId, progress) =>
        this.owner.pane()?.setPromptUploadProgress(eventId, progress),
      changed: (threadId, change) => {
        if (threadId !== this.selectedThreadId) return;
        const updateKinds = {
          submitted: "bottom",
          updated: "live",
          withdrawn: "preserve",
        } as const;
        this.conversationUpdateKind = updateKinds[change];
        this.owner.draw();
      },
      holdTurnChoices: (threadId, revision) =>
        this.heldTurnChoices.hold(threadId, revision),
      reportFailure: (threadId, error) =>
        this.owner.reportAbsence(threadId, error),
    },
  );
  readonly originReachable = () => this.promptSubmissions.originReachable();
  applyTaskStreamSync(message: TaskSyncMessage) {
    const { threadId, detail } = message;
    if (threadId !== this.selectedThreadId) return false;
    const bootstrap = message.reason === "stream-bootstrap";
    if (
      bootstrap &&
      !message.error &&
      this.metadata.keepsReadableOnBootstrap(threadId, detail)
    ) {
      return this.restartTaskBaseline(
        threadId,
        detail?.eventRevision,
        message.revision,
      );
    }
    return this.applyCanonicalTaskDetail(threadId, detail, {
      revision: message.revision,
      resetRevision: bootstrap,
      detailError: message.error,
      updateKind: this.liveConversationUpdateKind(threadId),
    });
  }

  // A change beside the conversation: the Task's status, title, settings, or
  // context. The conversation is left as it is; its items arrive as events.
  applyTaskStreamState(message: TaskStateMessage) {
    if (
      message.threadId !== this.selectedThreadId ||
      !this.metadata.applyState(message)
    ) {
      return false;
    }
    this.turnInterrupt.observe(
      message.task,
      message.worktreeContinuation?.status === "pending",
    );
    this.owner.draw();
    this.markDisplayedTaskSeen(message.threadId, this.metadata.current?.task);
    return true;
  }

  applyTaskFallbackDetail(
    detail: TaskDetail,
    { threadId, recovery }: { threadId: string; recovery: boolean },
  ) {
    return this.applyCanonicalTaskDetail(threadId, detail, {
      resetRevision: recovery,
      updateKind: recovery
        ? "live"
        : this.isInitialConversationLoadPending(threadId)
          ? "bottom"
          : "preserve",
    });
  }

  applyTaskStreamEvent(message: TaskEventMessage) {
    const { threadId } = message;
    if (threadId !== this.selectedThreadId) return;
    const entry = this.conversations.applyEvent(message);
    if (!entry) return;
    this.promptSubmissions.observe(threadId, [entry]);
    this.conversationUpdateKind = this.liveConversationUpdateKind(threadId);
    this.owner.draw();
  }

  applyCanonicalTaskDetail(
    threadId: string,
    detail: TaskDetail | null | undefined,
    {
      revision,
      resetRevision = false,
      updateKind = "preserve",
      detailError = null,
    }: {
      revision?: number;
      resetRevision?: boolean;
      updateKind?: Exclude<ConversationUpdateKind, "prepend" | null>;
      detailError?: unknown;
    } = {},
  ) {
    if (!this.isSelectedDetail(threadId, detail)) return false;
    if (detail.task && this.owner.acceptTask?.(detail.task) === false)
      return false;
    if (
      resetRevision &&
      !this.restartTaskBaseline(threadId, detail.eventRevision)
    ) {
      return false;
    }
    const events = this.conversations.applySnapshot(detail);
    if (!events) return false;
    const currentRead = this.metadata.applyDetail(detail, revision);
    this.promptSubmissions.observe(threadId, events);
    if (currentRead) {
      this.turnInterrupt.observe(
        detail.task,
        detail.worktreeContinuation?.status === "pending",
      );
      this.owner.received(detail, detailError);
    }
    this.displayConversationSnapshot(threadId, detail, updateKind);
    return true;
  }

  private applyOlderHistoryPage(
    threadId: string,
    detail: TaskDetail,
    cursor: string,
  ) {
    if (!this.isSelectedDetail(threadId, detail)) return;
    const events = this.conversations.applySnapshot(detail);
    if (!events) return;
    this.promptSubmissions.observe(threadId, events);
    this.metadata.seedIfMissing(detail);
    this.displayConversationSnapshot(threadId, detail, "prepend", cursor);
  }

  private isSelectedDetail(
    threadId: string,
    detail: TaskDetail | null | undefined,
  ): detail is TaskDetail {
    return (
      !!detail &&
      threadId === this.selectedThreadId &&
      taskDetailId(detail) === threadId
    );
  }

  private displayConversationSnapshot(
    threadId: string,
    detail: TaskDetail,
    updateKind: ConversationUpdateKind,
    cursor: string | null = null,
  ) {
    // accept() publishes synchronously. Draw with the snapshot's scroll
    // behavior once the retained events and their cursor agree.
    this.applyingHistorySnapshot = true;
    try {
      this.history.accept(detail, cursor, this.conversations.events(threadId));
    } finally {
      this.applyingHistorySnapshot = false;
    }
    this.conversationUpdateKind = updateKind;
    this.owner.draw();
    if (!detail.historyLoading) {
      this.finishInitialConversationLoad(threadId);
    }
    this.markDisplayedTaskSeen(threadId, this.metadata.current?.task);
  }

  // A server restart can publish both Task metadata and conversation events
  // at lower revisions. Keep the retained content while accepting that baseline.
  private restartTaskBaseline(
    threadId: string,
    eventRevision: number | undefined,
    revision?: number,
  ) {
    if (projectionRevision(eventRevision) === null) return false;
    this.metadata.restartRevision(threadId, revision);
    this.heldTurnChoices.restartRevision(threadId);
    this.conversations.resetRevision(threadId);
    this.history.activate(threadId);
    return true;
  }

  // A Task is seen only while its conversation shows in a visible window.
  // A folded card leaves the finished turn unseen.
  markDisplayedTaskSeen(threadId: string, task: Task | null | undefined) {
    if (
      !task?.unseen ||
      taskIdOf(task) !== threadId ||
      !this.owner.visible() ||
      document.visibilityState !== "visible"
    ) {
      return;
    }
    const completionKey =
      task.lastCompletedMs ?? task.recencyMs ?? task.updatedMs ?? "unknown";
    const requestKey = `${threadId}:${completionKey}`;
    if (this.seenRequestKeys.has(requestKey)) {
      return;
    }
    this.seenRequestKeys.add(requestKey);
    void markTaskSeen(threadId).catch((error) => {
      this.seenRequestKeys.delete(requestKey);
      this.owner.reportAbsence(threadId, error);
    });
  }

  private async sendFollowUpSubmission(
    submission: ComposerSubmitDetail,
    resolve: (result: SubmissionResult) => void,
  ) {
    const submissionId = `${submission.submissionId ?? ""}`;
    const threadId =
      `${submission.threadId ?? this.selectedThreadId ?? ""}`.trim();
    const prompt = `${submission.prompt ?? ""}`.trim();
    const attachments = [...(submission.attachments ?? [])];
    if (!submissionId || !threadId || (!prompt && !attachments.length)) {
      resolve({
        status: "rejected",
        error: localizedError(copy.couldNotIdentifyTaskPrompt),
      });
      return;
    }
    if (
      this.selectedThreadId !== threadId ||
      taskIdOf(this.metadata.current?.task) !== threadId
    ) {
      resolve({
        status: "rejected",
        error: localizedError(copy.promptBelongsTaskThatNoLongerSelected),
      });
      return;
    }
    if (isTaskTransportStale(this.owner.transport())) {
      resolve({
        status: "rejected",
        error: localizedError(
          copy.caffoldServerUnavailableWaitForTaskReconnect,
        ),
      });
      return;
    }
    const blocked = this.owner.unavailableReason();
    if (blocked) {
      resolve({
        status: "rejected",
        error: new Error(blocked),
      });
      return;
    }
    const task = this.metadata.current?.task;
    const options = isTaskActivelyWorking(task)
      ? { activeTurnId: task?.activeTurn?.id ?? null }
      : { ...submission.options, activeTurnId: null };
    await this.promptSubmissions.submit(
      { threadId, prompt, attachments, options },
      resolve,
    );
  }

  private async interruptSelectedTask() {
    if (isTaskTransportStale(this.owner.transport())) return;
    const request = this.turnInterrupt.start(
      this.selectedThreadId,
      this.metadata.current?.task,
      this.metadata.current?.worktreeContinuation?.status === "pending",
    );
    if (!request) return;
    const { threadId } = request;
    this.owner.pane()?.setComposer(this.followUpComposerState());
    const queuedTurnId = this.promptSubmissions.queuedTurn(threadId);
    let response: Awaited<ReturnType<typeof interruptTask>>;
    try {
      response = await interruptTask(
        threadId,
        queuedTurnId
          ? { queuedTurnId }
          : request.turnId
            ? { expectedTurnId: request.turnId }
            : {},
      );
      if (!response)
        throw localizedError(copy.serverReturnedNoResultForStopRequest);
    } catch (error) {
      const failure = taskResponseError(
        error,
        localizedError(copy.taskCouldNotBeStopped),
      );
      if (
        this.turnInterrupt.finish(request, failure) === "current" &&
        !this.owner.reportAbsence(threadId, failure)
      ) {
        this.owner.pane()?.setComposer(this.followUpComposerState());
      }
      return;
    }
    const reply = this.turnInterrupt.finish(request);
    if (!reply) return;
    const { cancelledPrompts, ...detail } = response;
    const restored = queuedTurnId
      ? this.promptSubmissions.reclaim(threadId, queuedTurnId)
      : cancelledPrompts;
    if (taskDetailId(detail) === threadId) {
      this.owner.pane()?.restoreCancelledPrompts(threadId, restored);
      if (reply === "superseded") return;
      if (
        this.applyCanonicalTaskDetail(threadId, detail, { updateKind: "live" })
      ) {
        return;
      }
    }
    this.owner.pane()?.setComposer(this.followUpComposerState());
  }
  private async resolveApproval(approvalId: string, decision: string) {
    if (
      !this.selectedThreadId ||
      !approvalId ||
      !decision ||
      isTaskTransportStale(this.owner.transport())
    ) {
      return;
    }

    const threadId = this.selectedThreadId;
    const request = resolveTaskApproval(threadId, approvalId, decision);
    this.approvalRequests.set(approvalId, request);
    const isCurrent = () => this.approvalRequests.get(approvalId) === request;
    this.owner.pane()?.setApprovalError(approvalId, null);

    try {
      const detail = await request;
      if (isCurrent()) {
        this.applyCanonicalTaskDetail(threadId, detail, { updateKind: "live" });
      }
    } catch (error) {
      if (isCurrent() && !this.owner.reportAbsence(threadId, error)) {
        this.owner.pane()?.setApprovalError(approvalId, error as Error);
      }
    } finally {
      if (isCurrent()) this.approvalRequests.delete(approvalId);
    }
  }

  get eventsPage() {
    return { nextCursor: this.history?.cursor ?? null };
  }

  get loadingOlderEvents() {
    return this.history?.state === "loading";
  }

  get historyLoadError() {
    return this.history?.error ?? null;
  }

  private loadOlderEvents(options: { retry?: boolean } = {}) {
    return this.history.request(options);
  }

  private readonly composerSubmissionState = (threadId: string) => {
    if (this.promptSubmissions.hasPending(threadId)) return "pending";
    const unknown = this.conversations
      .events(threadId)
      .some(
        (event) =>
          event?.type === "user_message" &&
          promptSubmissionState(event) ===
            PROMPT_SUBMISSION_STATE.OUTCOME_UNKNOWN,
      );
    return unknown ? PROMPT_SUBMISSION_STATE.OUTCOME_UNKNOWN : null;
  };

  private followUpComposerState(): FollowUpComposerState | null {
    const detail = this.metadata.current;
    const threadId = taskIdOf(detail?.task);
    if (!detail?.task || threadId !== this.selectedThreadId) return null;
    return {
      threadId,
      detail,
      cwd: this.owner.cwd(),
      transportState: this.owner.transport(),
      turnChoices: this.heldTurnChoices.forSettings(
        threadId,
        this.metadata.revisionFor(threadId),
      ),
      allowHandoff: this.owner.allowHandoff(),
      uploading: this.promptSubmissions.isUploading(threadId),
      interrupting: this.turnInterrupt.loading,
      interruptError: this.turnInterrupt.error?.message ?? "",
      unavailableReason: this.owner.unavailableReason(),
    };
  }

  private isInitialConversationLoadPending(threadId = this.selectedThreadId) {
    return this.initialConversationLoad?.threadId === threadId;
  }

  private liveConversationUpdateKind(threadId = this.selectedThreadId) {
    return this.isInitialConversationLoadPending(threadId) ? "bottom" : "live";
  }

  finishInitialConversationLoad(threadId: string) {
    if (this.initialConversationLoad?.threadId === threadId) {
      this.initialConversationLoad = null;
    }
  }

  private conversationSnapshot() {
    const threadId = this.selectedThreadId;
    const current = this.metadata.current?.task;
    const task = current && taskIdOf(current) === threadId ? current : null;
    const transportState = this.owner.transport();
    return {
      threadId,
      task,
      events: task ? this.promptSubmissions.visibleEvents(threadId) : [],
      eventsPage: task ? this.eventsPage : { nextCursor: null },
      loadingOlder: Boolean(task && this.loadingOlderEvents),
      detailError:
        task && !isTaskTransportStale(transportState)
          ? this.owner.detailError()
          : null,
      historyError: task ? this.historyLoadError : null,
      worktreeContinuation: task
        ? this.metadata.current?.worktreeContinuation
        : null,
      transportState,
      updateKind: task ? this.conversationUpdateKind : null,
    };
  }
  paneIntent(event: CustomEvent<ConversationPaneIntent>) {
    event.stopPropagation();
    const intent = event.detail;
    switch (intent?.type) {
      case "older-history":
        void this.loadOlderEvents({ retry: intent.retry });
        break;
      case "retry-detail":
        this.owner.retry();
        break;
      case "approval":
        void this.resolveApproval(intent.approvalId, intent.decision);
        break;
      case "submit":
        void this.sendFollowUpSubmission(
          intent.submission,
          intent.resolve,
        ).catch((error) => intent.resolve({ status: "rejected", error }));
        break;
      case "interrupt":
        this.promptSubmissions.stopUpload(this.selectedThreadId);
        void this.interruptSelectedTask();
        break;
    }
  }

  composerOptionsEnded(
    event: HTMLElementEventMap["caffold:composer-options-ended"],
  ) {
    event.stopPropagation();
    this.heldTurnChoices.forget(event.detail.threadId);
  }
}
