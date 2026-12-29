import {
  getTask,
  interruptTask,
  markTaskSeen,
  resolveTaskApproval,
  type Task,
  type TaskDetail,
  type TaskFileLink,
  type TaskResponseError,
  type TaskSettingChange,
  type TaskSettings,
  taskResponseError,
  updateTaskSettings,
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
  workspaceId?(): string | undefined;
  pane(): CaffoldConversationPane | undefined | null;
  draw(): void;
  fileHref(taskId: string, link: TaskFileLink): string | null;
  acceptTask?(task: Task): boolean;
  received(detail: TaskDetail, error: unknown): void;
  reportAbsence(taskId: string, error: unknown): boolean;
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
  // Leaving this visit invalidates its outstanding selection.
  private settingRequest: ReturnType<typeof updateTaskSettings> | null = null;
  private selectedTaskId = "";
  constructor(private readonly owner: ConversationOwner) {}

  activate(taskId: string) {
    if (this.selectedTaskId !== taskId) this.settingRequest = null;
    this.selectedTaskId = taskId;
    this.metadata.retainFor(taskId);
    this.history.activate(taskId);
  }

  beginRead(taskId: string) {
    this.initialConversationLoad = this.owner.pane()?.hasScrollSnapshot(taskId)
      ? null
      : { taskId };
  }

  suspend() {
    this.settingRequest = null;
    this.history.deactivate();
  }

  leave() {
    this.settingRequest = null;
    this.history.deactivate();
    this.turnInterrupt.leave();
    this.approvalRequests.clear();
    this.initialConversationLoad = null;
  }

  disconnect() {
    this.settingRequest = null;
    this.heldTurnChoices.clear();
  }

  get waitingForHistory() {
    return (
      Boolean(this.metadata.current?.historyLoading) &&
      this.conversations.events(this.selectedTaskId).length === 0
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
  private readonly conversations = new TaskConversations((id, link) =>
    this.owner.fileHref(id, link),
  );
  private readonly seenRequestKeys = new Set<string>();
  private readonly history: ConversationHistory = new ConversationHistory({
    load: (taskId, cursor, options) =>
      getTask(taskId, cursor, options).catch((error) => {
        this.owner.reportAbsence(taskId, error);
        throw error;
      }),
    apply: (detail, { taskId, cursor }) =>
      this.applyOlderHistoryPage(taskId, detail, cursor),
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
  private initialConversationLoad: { taskId: string } | null = null;
  private readonly promptSubmissions = new PromptSubmissions(
    this.conversations,
    {
      progress: (eventId, progress) =>
        this.owner.pane()?.setPromptUploadProgress(eventId, progress),
      changed: (taskId, change) => {
        if (taskId !== this.selectedTaskId) return;
        const updateKinds = {
          submitted: "bottom",
          updated: "live",
          withdrawn: "preserve",
        } as const;
        this.conversationUpdateKind = updateKinds[change];
        this.owner.draw();
      },
      holdTurnChoices: (taskId, revision) =>
        this.heldTurnChoices.hold(taskId, revision),
      reportFailure: (taskId, error) => this.requestFailed(taskId, error),
    },
  );
  readonly originReachable = () => this.promptSubmissions.originReachable();

  applyTaskStreamSync(message: TaskSyncMessage) {
    const { taskId, detail } = message;
    if (taskId !== this.selectedTaskId) return false;
    const bootstrap = message.reason === "stream-bootstrap";
    if (
      bootstrap &&
      !message.error &&
      this.metadata.keepsReadableOnBootstrap(taskId, detail)
    ) {
      return this.restartTaskBaseline(
        taskId,
        detail?.eventRevision,
        message.revision,
      );
    }
    return this.applyCanonicalTaskDetail(taskId, detail, {
      revision: message.revision,
      resetRevision: bootstrap,
      detailError: message.error,
      updateKind: this.liveConversationUpdateKind(taskId),
    });
  }

  // A change beside the conversation: the Task's status, title, settings, or
  // context. The conversation is left as it is; its items arrive as events.
  applyTaskStreamState(message: TaskStateMessage) {
    if (
      message.taskId !== this.selectedTaskId ||
      !this.metadata.applyState(message)
    ) {
      return false;
    }
    this.turnInterrupt.observe(
      message.task,
      message.worktreeContinuation?.status === "pending",
    );
    this.owner.draw();
    this.markDisplayedTaskSeen(message.taskId, this.metadata.current?.task);
    return true;
  }

  applyTaskFallbackDetail(
    detail: TaskDetail,
    { taskId, recovery }: { taskId: string; recovery: boolean },
  ) {
    return this.applyCanonicalTaskDetail(taskId, detail, {
      resetRevision: recovery,
      updateKind: recovery
        ? "live"
        : this.isInitialConversationLoadPending(taskId)
          ? "bottom"
          : "preserve",
    });
  }

  applyTaskStreamEvent(message: TaskEventMessage) {
    const { taskId } = message;
    if (taskId !== this.selectedTaskId) return;
    const entry = this.conversations.applyEvent(message);
    if (!entry) return;
    this.promptSubmissions.observe(taskId, [entry]);
    this.conversationUpdateKind = this.liveConversationUpdateKind(taskId);
    this.owner.draw();
  }

  applyCanonicalTaskDetail(
    taskId: string,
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
    if (!this.isSelectedDetail(taskId, detail)) return false;
    if (detail.task && this.owner.acceptTask?.(detail.task) === false)
      return false;
    if (
      resetRevision &&
      !this.restartTaskBaseline(taskId, detail.eventRevision)
    ) {
      return false;
    }

    const events = this.conversations.applySnapshot(detail);
    if (!events) return false;
    const currentRead = this.metadata.applyDetail(detail, revision);
    this.promptSubmissions.observe(taskId, events);
    if (currentRead) {
      this.turnInterrupt.observe(
        detail.task,
        detail.worktreeContinuation?.status === "pending",
      );
      this.owner.received(detail, detailError);
    }
    this.displayConversationSnapshot(taskId, detail, updateKind);
    return true;
  }

  private applyOlderHistoryPage(
    taskId: string,
    detail: TaskDetail,
    cursor: string,
  ) {
    if (!this.isSelectedDetail(taskId, detail)) return;
    const events = this.conversations.applySnapshot(detail);
    if (!events) return;
    this.promptSubmissions.observe(taskId, events);
    this.metadata.seedIfMissing(detail);
    this.displayConversationSnapshot(taskId, detail, "prepend", cursor);
  }

  private isSelectedDetail(
    taskId: string,
    detail: TaskDetail | null | undefined,
  ): detail is TaskDetail {
    return (
      !!detail &&
      taskId === this.selectedTaskId &&
      taskDetailId(detail) === taskId
    );
  }

  private displayConversationSnapshot(
    taskId: string,
    detail: TaskDetail,
    updateKind: ConversationUpdateKind,
    cursor: string | null = null,
  ) {
    // accept() publishes synchronously. Draw with the snapshot's scroll
    // behavior once the retained events and their cursor agree.
    this.applyingHistorySnapshot = true;
    try {
      this.history.accept(detail, cursor, this.conversations.events(taskId));
    } finally {
      this.applyingHistorySnapshot = false;
    }
    this.conversationUpdateKind = updateKind;
    this.owner.draw();
    if (!detail.historyLoading) {
      this.finishInitialConversationLoad(taskId);
    }
    this.markDisplayedTaskSeen(taskId, this.metadata.current?.task);
  }

  // A server restart can publish both Task metadata and conversation events
  // at lower revisions. Keep the retained content while accepting that baseline.
  private restartTaskBaseline(
    taskId: string,
    eventRevision: number | undefined,
    revision?: number,
  ) {
    if (projectionRevision(eventRevision) === null) return false;
    this.settingRequest = null;
    this.metadata.restartRevision(taskId, revision);
    this.heldTurnChoices.restartRevision(taskId);
    this.conversations.resetRevision(taskId);
    this.history.activate(taskId);
    return true;
  }

  // A Task is seen only while its conversation shows in a visible window.
  // A folded card leaves the finished turn unseen.
  markDisplayedTaskSeen(taskId: string, task: Task | null | undefined) {
    if (
      !task?.unseen ||
      taskIdOf(task) !== taskId ||
      !this.owner.visible() ||
      document.visibilityState !== "visible"
    ) {
      return;
    }
    const completionKey =
      task.lastCompletedMs ?? task.recencyMs ?? task.updatedMs ?? "unknown";
    const requestKey = `${taskId}:${completionKey}`;
    if (this.seenRequestKeys.has(requestKey)) {
      return;
    }
    this.seenRequestKeys.add(requestKey);
    void markTaskSeen(taskId).catch((error) => {
      this.seenRequestKeys.delete(requestKey);
      this.owner.reportAbsence(taskId, error);
    });
  }

  private async updateSetting(change: TaskSettingChange) {
    const detail = this.metadata.current;
    if (!detail?.task || this.settingRequest) return;

    const { botId } = detail.task;
    const workspaceId = this.owner.workspaceId?.();
    const taskId = this.selectedTaskId;
    const request = updateTaskSettings(taskId, {
      bot: botId && workspaceId ? { botId, workspaceId } : undefined,
      expected: shownSettings(detail),
      change,
    });
    this.settingRequest = request;
    this.owner.pane()?.setRequestError("");
    this.owner.draw();

    try {
      const { revision, settings } = await request;
      if (this.settingRequest === request)
        this.metadata.applySettings(revision, settings);
    } catch (error) {
      if (this.settingRequest !== request) return;
      this.owner.pane()?.setRequestError(taskResponseError(error));
      await this.requestFailed(taskId, error);
    } finally {
      if (this.settingRequest === request) {
        this.settingRequest = null;
        this.owner.draw();
      }
    }
  }

  // Both sending and picking can reveal an older window. Read once, without
  // repeating the action or disturbing the draft.
  private async requestFailed(taskId: string, error: unknown) {
    if (this.owner.reportAbsence(taskId, error)) return;
    if (taskResponseError(error).code !== "task_settings_changed") return;

    const detail = this.metadata.current;
    if (!this.isSelectedDetail(taskId, detail)) return;

    try {
      const latest = await getTask(taskId);
      if (this.metadata.current === detail)
        this.applyCanonicalTaskDetail(taskId, latest);
    } catch (failure) {
      this.owner.reportAbsence(taskId, failure);
    }
  }

  private async sendFollowUpSubmission(
    submission: ComposerSubmitDetail,
    resolve: (result: SubmissionResult) => void,
  ) {
    const submissionId = `${submission.submissionId ?? ""}`;
    const taskId = `${submission.taskId ?? this.selectedTaskId ?? ""}`.trim();
    const prompt = `${submission.prompt ?? ""}`.trim();
    const attachments = [...(submission.attachments ?? [])];
    if (!submissionId || !taskId || (!prompt && !attachments.length)) {
      resolve({
        status: "rejected",
        error: localizedError(copy.couldNotIdentifyTaskPrompt),
      });
      return;
    }
    if (
      this.selectedTaskId !== taskId ||
      taskIdOf(this.metadata.current?.task) !== taskId
    ) {
      resolve({
        status: "rejected",
        error: localizedError(copy.promptBelongsTaskThatNoLongerSelected),
      });
      return;
    }
    if (this.settingRequest || isTaskTransportStale(this.owner.transport())) {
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

    // Freeze the shown selection before an upload can yield to another window.
    const detail = this.metadata.current;
    const options = isTaskActivelyWorking(detail?.task)
      ? { activeTurnId: detail?.task?.activeTurn?.id ?? null }
      : {
          ...submission.options,
          expected: detail ? shownSettings(detail) : undefined,
          activeTurnId: null,
        };
    await this.promptSubmissions.submit(
      {
        taskId,
        prompt,
        attachments,
        options: { ...options, workspaceId: this.owner.workspaceId?.() },
      },
      resolve,
    );
  }

  private async interruptSelectedTask() {
    if (isTaskTransportStale(this.owner.transport())) return;
    const request = this.turnInterrupt.start(
      this.selectedTaskId,
      this.metadata.current?.task,
      this.metadata.current?.worktreeContinuation?.status === "pending",
    );
    if (!request) return;

    const { taskId } = request;
    this.owner.pane()?.setComposer(this.followUpComposerState());
    const queuedTurnId = this.promptSubmissions.queuedTurn(taskId);
    let response: Awaited<ReturnType<typeof interruptTask>>;
    try {
      response = await interruptTask(
        taskId,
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
        !this.owner.reportAbsence(taskId, failure)
      ) {
        this.owner.pane()?.setComposer(this.followUpComposerState());
      }
      return;
    }

    const reply = this.turnInterrupt.finish(request);
    if (!reply) return;
    const { cancelledPrompts, ...detail } = response;
    const restored = queuedTurnId
      ? this.promptSubmissions.reclaim(taskId, queuedTurnId)
      : cancelledPrompts;
    if (taskDetailId(detail) === taskId) {
      this.owner.pane()?.restoreCancelledPrompts(taskId, restored);
      if (reply === "superseded") return;
      if (
        this.applyCanonicalTaskDetail(taskId, detail, { updateKind: "live" })
      ) {
        return;
      }
    }
    this.owner.pane()?.setComposer(this.followUpComposerState());
  }

  private async resolveApproval(approvalId: string, decision: string) {
    if (
      !this.selectedTaskId ||
      !approvalId ||
      !decision ||
      isTaskTransportStale(this.owner.transport())
    ) {
      return;
    }

    const taskId = this.selectedTaskId;
    const request = resolveTaskApproval(taskId, approvalId, decision);
    this.approvalRequests.set(approvalId, request);
    const isCurrent = () => this.approvalRequests.get(approvalId) === request;
    this.owner.pane()?.setApprovalError(approvalId, null);

    try {
      const detail = await request;
      if (isCurrent()) {
        this.applyCanonicalTaskDetail(taskId, detail, { updateKind: "live" });
      }
    } catch (error) {
      if (isCurrent() && !this.owner.reportAbsence(taskId, error)) {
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

  private readonly composerSubmissionState = (taskId: string) => {
    if (this.promptSubmissions.hasPending(taskId)) return "pending";
    const unknown = this.conversations
      .events(taskId)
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
    const taskId = taskIdOf(detail?.task);
    if (!detail?.task || taskId !== this.selectedTaskId) return null;
    return {
      taskId,
      detail,
      cwd: this.owner.cwd(),
      transportState: this.owner.transport(),
      turnChoices: this.heldTurnChoices.forSettings(
        taskId,
        this.metadata.revisionFor(taskId),
      ),
      allowHandoff: this.owner.allowHandoff(),
      uploading: this.promptSubmissions.isUploading(taskId),
      interrupting: this.turnInterrupt.loading,
      updatingSettings: Boolean(this.settingRequest),
      interruptError: this.turnInterrupt.error?.message ?? "",
      unavailableReason: this.owner.unavailableReason(),
    };
  }

  private isInitialConversationLoadPending(taskId = this.selectedTaskId) {
    return this.initialConversationLoad?.taskId === taskId;
  }

  private liveConversationUpdateKind(taskId = this.selectedTaskId) {
    return this.isInitialConversationLoadPending(taskId) ? "bottom" : "live";
  }

  finishInitialConversationLoad(taskId: string) {
    if (this.initialConversationLoad?.taskId === taskId) {
      this.initialConversationLoad = null;
    }
  }

  private conversationSnapshot() {
    const taskId = this.selectedTaskId;
    const current = this.metadata.current?.task;
    const task = current && taskIdOf(current) === taskId ? current : null;
    const transportState = this.owner.transport();
    return {
      taskId,
      task,
      events: task ? this.promptSubmissions.visibleEvents(taskId) : [],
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
      case "setting":
        void this.updateSetting(intent.change);
        break;
      case "submit":
        void this.sendFollowUpSubmission(
          intent.submission,
          intent.resolve,
        ).catch((error) => intent.resolve({ status: "rejected", error }));
        break;
      case "interrupt":
        this.promptSubmissions.stopUpload(this.selectedTaskId);
        void this.interruptSelectedTask();
        break;
    }
  }

  composerOptionsEnded(
    event: HTMLElementEventMap["caffold:composer-options-ended"],
  ) {
    event.stopPropagation();
    this.heldTurnChoices.forget(event.detail.taskId);
  }
}

function shownSettings(detail: TaskDetail): TaskSettings {
  return {
    model: detail.model,
    effort: detail.reasoningEffort,
    speed: detail.speed ?? "default",
    permissionMode: detail.permissionMode,
  };
}
