import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import {
  emptyActionHintScope,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type ArchivedTask,
  archiveTask,
  forceArchiveTask,
  getTask,
  INCOMPLETE_TASK_ARCHIVE_CODE,
  interruptTask,
  markTaskSeen,
  pinTask,
  resolveTaskApproval,
  restoreTask,
  type Task,
  type TaskDetail,
  type TaskEvent,
  type TaskFileLink,
  type TaskResponseError,
  taskAbsence,
  taskAlreadyActive,
  taskResponseError,
  unpinTask,
} from "#app/api.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { routeDomain } from "#app/navigation-routes.js";
import { CAFFOLD_ORIGIN_REACHABLE_EVENT } from "#app/origin-reachability.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import {
  emptyScrollSurfaceScope,
  hasScrollLayoutBox,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import "#components/loading-text.js";
import type {
  CaffoldTaskComposer,
  ComposerIntentDetail,
  ComposerSubmission,
  ComposerSubmitDetail,
} from "../../components/composer.js";
import "../../components/task-absence.js";
import type {
  CaffoldTaskAbsence,
  TaskAbsenceIntent,
} from "../../components/task-absence.js";
import {
  isTaskActivelyWorking,
  isTaskTransportStale,
  PROMPT_SUBMISSION_STATE,
  promptSubmissionState,
  TASK_TRANSPORT_STATE,
  type TaskTransportState,
  taskThreadStatusType,
} from "../../runtime-state.js";
import { cleanLogicalPath } from "../../task-format.js";
import {
  taskDetailThreadId,
  taskRepositoryPath,
  taskThreadId,
} from "../../task-list-model.js";
import "./components/broken-delete-dialog.js";
import type { CaffoldBrokenTaskDeleteDialog } from "./components/broken-delete-dialog.js";
import "./components/conversation.js";
import type {
  CaffoldTaskConversation,
  ConversationIntent,
  ConversationSnapshot,
} from "./components/conversation.js";
import "./components/current-plan.js";
import "./components/follow-up-composer-dock.js";
import type { CaffoldTaskFollowUpComposerDock } from "./components/follow-up-composer-dock.js";
import "./components/handoff-dialog.js";
import type { CaffoldTaskCurrentPlan } from "./components/current-plan.js";
import type { CaffoldTaskHandoffDialog } from "./components/handoff-dialog.js";
import "./components/task-detail-notice.js";
import type {
  CaffoldTaskDetailNotice,
  TaskDetailNoticeIntent,
  TaskDetailNoticeSnapshot,
} from "./components/task-detail-notice.js";
import "./components/task-fork-dialog.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { ServerPaths } from "../../components/directory-path.js";
import { NORMAL_SPEED } from "../../components/task-turn-options.js";
import type {
  BrokenTaskDeleteIntent,
  TaskDetailIntent,
} from "../task-detail-intent-event.js";
import { TASK_DETAIL_INTENT_EVENT } from "../task-detail-intent-event.js";
import type { TaskDetailTransportChangeDetail } from "../task-detail-transport-change-event.js";
import { TASK_DETAIL_TRANSPORT_CHANGE_EVENT } from "../task-detail-transport-change-event.js";
import type {
  CaffoldTaskForkDialog,
  TaskForkFailedDetail,
} from "./components/task-fork-dialog.js";
import "./components/force-archive-dialog.js";
import type {
  CaffoldTaskForceArchiveDialog,
  ForceArchiveConfirmation,
} from "./components/force-archive-dialog.js";
import { TaskArchive } from "./layout/archive.js";
import {
  ConversationProjection,
  projectionRevision,
} from "./layout/conversation.js";
import { HeldTurnChoices } from "./layout/held-turn-choices.js";
import { ConversationHistory } from "./layout/history.js";
import { PromptSubmissions } from "./layout/prompt-submission.js";
import {
  type TaskDetailOutcome,
  TaskDetailSession,
  type TaskEventMessage,
  type TaskStateMessage,
  type TaskSyncMessage,
} from "./session.js";

import styles from "./layout.css.js";

const ARCHIVING = "Unavailable while the Task is archiving.";

// The surface of the open Task that Detail shows.
type TaskDetailView = "conversation" | "review" | "git" | "github" | "terminal";

type TaskPanePresentation =
  | "pane"
  | "waiting"
  | "absence"
  | TaskDetailNoticeSnapshot;

// The route Detail opened a Task on.
interface TaskRoute {
  kind: string;
  threadId?: string;
  review?: unknown;
  terminal?: unknown;
}

// A request about the open Task: whether it runs, and why the last one failed.
interface ActionState {
  loading: boolean;
  error: Error | null;
}

// What the Task screen tells its owner about the open Task: the Task once
// read, its live connection, whether it is absent, where it works, and its
// Archive, Fork, and pin requests.
export interface TaskSubjectSnapshot {
  workspaceAccess?: TaskDetail["workspaceAccess"];
  task: Task | null;
  transportState: TaskTransportState;
  absent: boolean;
  contextPath: string;
  provider: string;
  archiveState: TaskArchive["snapshot"];
  pinState: ActionState;
}

// A pin this screen changed; `listed` settles once the Task list has read it
// back.
export interface TaskPinChangedHandoff {
  listed: Promise<unknown> | null;
}

type UpdateKind = ConversationSnapshot["updateKind"];

/**
 * The open Task's conversation, the Current Plan and Composer that follow it,
 * and what shows in their place while the Task cannot be read.
 *
 * The Tasks Detail layout opens a Task here and reads its state right after,
 * so it draws at once wherever its state changes. The conversation pane stays
 * once drawn, hidden under whatever shows in its place. Its dock keeps each
 * Task's Composer.
 */
@customElement("caffold-task-detail")
export class CaffoldTaskDetail extends CaffoldElement {
  static override styles = styles;

  private reviewView: TaskDetailView = "conversation";
  // Whether Detail shows this Task's conversation in its floating card over a
  // screen that shows a file. The route's view stays what it is.
  private floatingConversationShown = false;
  private taskDetail: TaskDetail | null = null;
  private readonly taskDetailRevisionByThread = new Map<string, number>();
  private readonly heldTurnChoices = new HeldTurnChoices();
  private readonly projectionsByThread = new Map<
    string,
    ConversationProjection
  >();
  private events: TaskEvent[] = [];
  private eventsThreadId = "";
  private readonly eventsByThread = new Map<string, TaskEvent[]>();
  private detailLoadError: TaskResponseError | null = null;
  loading = false;
  private selectedThreadId = "";
  private liveUpdates: WorkspaceLiveUpdates | null = null;
  private managedTask: { threadId: string; title?: string } | null = null;
  private missingSectionId = "";
  private readonly detailSession: TaskDetailSession = new TaskDetailSession({
    subscribe: (threadId, listener) => {
      if (!this.liveUpdates) {
        throw new Error("Workspace live updates are unavailable.");
      }
      return this.liveUpdates.subscribeTaskDetail(threadId, listener);
    },
    onTaskSync: (message) => this.applyTaskStreamSync(message),
    onTaskState: (message) => this.applyTaskStreamState(message),
    onTaskEvent: (message) => this.applyTaskStreamEvent(message),
    onFallbackDetail: (detail, context) =>
      this.applyTaskFallbackDetail(detail, context),
    onStateChange: (state, previousState) =>
      this.handleStreamStateChange(state, previousState),
    onSubjectAbsent: () => this.handleSubjectAbsent(),
  });
  private readonly seenRequestKeys = new Set<string>();
  private readonly history: ConversationHistory = new ConversationHistory({
    load: (threadId, cursor, options) =>
      getTask(threadId, cursor, options).catch((error) => {
        this.reportTaskAbsence(threadId, error);
        throw error;
      }),
    apply: (detail, { threadId, cursor }) =>
      this.applyCanonicalTaskDetail(threadId, detail, {
        preserveCurrentTask: true,
        historyPage: true,
        historyCursor: cursor,
        updateKind: "prepend",
      }),
    change: () => {
      if (this.applyingCanonicalDetail) {
        return;
      }
      this.conversationUpdateKind = "preserve";
      this.draw();
    },
  });
  private applyingCanonicalDetail = false;
  private interruptActionToken = 0;
  private interruptStateValue: ActionState = { loading: false, error: null };
  private readonly archive = new TaskArchive();
  private pinActionToken = 0;
  private pinStateValue: ActionState = { loading: false, error: null };
  private approvalActionToken = 0;
  private restoreActionToken = 0;
  private restoreStateValue: ActionState = { loading: false, error: null };
  private absentTaskTitle = "";
  private conversationUpdateKind: UpdateKind = null;
  private initialConversationLoad: { threadId: string } | null = null;
  private readonly promptSubmissions = new PromptSubmissions({
    events: (threadId) => this.eventsByThread.get(threadId) ?? [],
    setEvents: (threadId, events) => this.setThreadEvents(threadId, events),
    progress: (eventId, progress) =>
      this.conversationComponent.value?.setPromptUploadProgress(
        eventId,
        progress,
      ),
    changed: (threadId, change) => {
      if (threadId !== this.selectedThreadId) return;
      const updateKinds = {
        submitted: "bottom",
        updated: "live",
        withdrawn: "preserve",
      } as const;
      this.conversationUpdateKind = updateKinds[change];
      this.draw();
    },
    holdTurnChoices: (threadId, revision) =>
      this.heldTurnChoices.hold(threadId, revision),
    reportFailure: (threadId, error) => this.reportTaskAbsence(threadId, error),
  });
  private readonly originReachable = () =>
    this.promptSubmissions.originReachable();
  // The conversation pane once drawn: the Task and surface it last showed.
  private pane: { threadId: string; view: TaskDetailView } | null = null;
  private presentation: TaskPanePresentation = "waiting";
  private readonly conversationPane = new DrawnRef<HTMLElement>(this);
  private readonly conversationComponent =
    new DrawnRef<CaffoldTaskConversation>(this);
  private readonly handoffDialog = new DrawnRef<CaffoldTaskHandoffDialog>(this);
  private readonly forkDialog = new DrawnRef<CaffoldTaskForkDialog>(this);
  private readonly currentPlanComponent = new DrawnRef<CaffoldTaskCurrentPlan>(
    this,
  );
  private readonly composerDock = new DrawnRef<CaffoldTaskFollowUpComposerDock>(
    this,
  );
  private readonly brokenDeleteDialog =
    new DrawnRef<CaffoldBrokenTaskDeleteDialog>(this);
  private readonly forceArchiveDialog =
    new DrawnRef<CaffoldTaskForceArchiveDialog>(this);
  private readonly absenceNotice = new DrawnRef<CaffoldTaskAbsence>(this);
  private readonly detailNotice = new DrawnRef<CaffoldTaskDetailNotice>(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener(
      CAFFOLD_ORIGIN_REACHABLE_EVENT,
      this.originReachable,
    );
    this.draw();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener(
      CAFFOLD_ORIGIN_REACHABLE_EVENT,
      this.originReachable,
    );
    this.deactivate();
    this.heldTurnChoices.clear();
  }

  setLiveUpdates(liveUpdates: WorkspaceLiveUpdates | null | undefined) {
    this.performUpdate();
    this.liveUpdates = liveUpdates ?? null;
    this.currentPlanComponent.value?.setLiveUpdates(this.liveUpdates);
  }

  prepare(
    threadId: string | null | undefined,
    options: { preserveLoadedTask?: boolean; route?: TaskRoute | null } = {},
  ) {
    this.performUpdate();
    const targetThreadId = `${threadId ?? ""}`.trim();
    if (!targetThreadId) {
      this.deactivate();
      return;
    }
    if (
      options.preserveLoadedTask &&
      this.selectedThreadId === targetThreadId &&
      taskDetailThreadId(this.taskDetail) === targetThreadId
    ) {
      const wasShown = this.shownView === "conversation";
      this.reviewView = taskDetailSurface(options.route, targetThreadId);
      if (wasShown && this.shownView !== "conversation") {
        this.conversationComponent.value?.setActive(false);
      }
      this.detailLoadError = null;
      this.activateThreadEvents(targetThreadId);
      this.draw();
      return;
    }

    if (this.selectedThreadId !== targetThreadId) {
      this.handoffDialog.value?.deactivate();
      this.forkDialog.value?.deactivate();
      this.brokenDeleteDialog.value?.reset();
      this.forceArchiveDialog.value?.reset();
      this.composerDock.value?.deactivate();
      this.history.deactivate();
      this.interruptActionToken += 1;
      this.interruptStateValue = { loading: false, error: null };
      this.archive.leave();
      this.pinActionToken += 1;
      this.pinStateValue = { loading: false, error: null };
      this.approvalActionToken += 1;
      this.restoreActionToken += 1;
      this.restoreStateValue = { loading: false, error: null };
      this.absentTaskTitle = "";
      this.reviewView = "conversation";
      this.detailSession.deactivate();
    }

    this.selectedThreadId = targetThreadId;
    this.history.activate(targetThreadId);
    this.reviewView = taskDetailSurface(options.route, targetThreadId);
    this.activateThreadEvents(targetThreadId);
    this.taskDetail =
      taskDetailThreadId(this.taskDetail) === targetThreadId
        ? this.taskDetail
        : null;
    this.detailLoadError = null;
    this.draw();
  }

  async open(
    threadId: string | null | undefined,
    options: { preserveLoadedTask?: boolean; route?: TaskRoute | null } = {},
  ) {
    const targetThreadId = `${threadId ?? ""}`.trim();
    this.prepare(targetThreadId, options);
    if (!targetThreadId) {
      return null;
    }
    if (
      options.preserveLoadedTask &&
      taskDetailThreadId(this.taskDetail) === targetThreadId
    ) {
      this.loading = false;
      this.markDisplayedTaskSeen(targetThreadId, this.taskDetail?.task);
      void this.detailSession.attach(targetThreadId);
      return this.taskDetail;
    }
    return await this.openTask(targetThreadId);
  }

  adoptCreatedDetail(
    detail: TaskDetail | null | undefined,
    submission?: Partial<ComposerSubmission> | null,
  ) {
    const threadId = taskDetailThreadId(detail);
    if (!threadId || !detail?.task) {
      return false;
    }
    // Creation hands Detail a new Task before its route opens. Bind that Task
    // through the ordinary identity transition so no request or pagination
    // state from the previously selected Task can be applied to it.
    this.prepare(threadId);
    if (
      !this.applyCanonicalTaskDetail(threadId, detail, {
        resetRevision: true,
        updateKind: "bottom",
      })
    ) {
      return false;
    }
    if (submission && !this.submitCreatedTaskPrompt(threadId, submission)) {
      return false;
    }
    void this.detailSession.attach(threadId);
    return true;
  }

  // Move the browser-owned initial submission into the new Task before its
  // route takes over. From this point on it is an ordinary prompt request: the
  // same optimistic event, exact accepted item identity, failure classifier,
  // composer restoration, and reconciliation used by every later message.
  private submitCreatedTaskPrompt(
    threadId: string,
    submission: Partial<ComposerSubmission>,
  ) {
    const composer = this.composerDock.value?.activeComposer;
    if (
      !composer ||
      composer.context.threadId !== threadId ||
      this.selectedThreadId !== threadId
    ) {
      return false;
    }
    const adopted = composer.adoptSubmission({
      ...submission,
      threadId,
    });
    if (!adopted) {
      return false;
    }
    void this.sendFollowUpSubmission(composer, adopted).catch((error) => {
      composer.resolveSubmission(adopted.submissionId, {
        status: "rejected",
        error,
      });
    });
    return true;
  }

  deactivate({ retainComposerDom = false } = {}) {
    this.endTaskRequests();
    this.restoreActionToken += 1;
    this.restoreStateValue = { loading: false, error: null };
    this.detailSession.deactivate();
    this.conversationComponent.value?.setActive(false);
    this.composerDock.value?.deactivate({ retainComposerDom });
    this.currentPlanComponent.value?.deactivate();
  }

  // Ends the open Task's requests, including older history and Task actions.
  private endTaskRequests() {
    this.handoffDialog.value?.deactivate();
    this.forkDialog.value?.deactivate();
    this.brokenDeleteDialog.value?.reset();
    this.forceArchiveDialog.value?.reset();
    this.history.deactivate();
    this.interruptActionToken += 1;
    this.interruptStateValue = { loading: false, error: null };
    this.archive.leave();
    this.pinActionToken += 1;
    this.pinStateValue = { loading: false, error: null };
    this.approvalActionToken += 1;
    this.initialConversationLoad = null;
  }

  currentDetail() {
    return this.taskDetail;
  }

  detailSnapshot(): TaskSubjectSnapshot {
    const task = this.taskDetail?.task ?? null;
    return {
      task: task && taskThreadId(task) === this.selectedThreadId ? task : null,
      transportState: this.detailSession.state,
      absent: Boolean(this.detailSession.absence),
      contextPath: this.activeCwdPath(),
      provider: `${this.taskDetail?.provider ?? ""}`.trim(),
      archiveState: this.archive.snapshot,
      workspaceAccess: this.taskDetail?.workspaceAccess,
      pinState: this.pinStateValue,
    };
  }

  actionHintScope() {
    const scopeId = `task:${this.selectedThreadId}`;
    const own = mergeActionHintScopes({
      mutationRoots: [this, this.renderRoot],
    });
    if (this.hidden || !this.selectedThreadId) {
      return emptyActionHintScope();
    }
    const notice = this.absenceNotice.value;
    if (notice) {
      return notice.actionHintScope({
        scopeId: `${scopeId}:absence`,
        clipRoots: [this],
      });
    }
    const pane = this.conversationPane.value;
    if (this.presentation !== "pane") {
      return mergeActionHintScopes(
        own,
        this.detailNotice.value?.actionHintScope({
          scopeId,
          clipRoots: [this],
        }),
      );
    }
    if (this.shownView !== "conversation" || !pane) {
      return own;
    }
    const clipRoots = [this, pane];
    return mergeActionHintScopes(
      own,
      this.handoffDialog.value?.actionHintScope(),
      this.composerDock.value?.actionHintScope({ scopeId, clipRoots }),
      this.conversationComponent.value?.actionHintScope({
        scopeId: `${scopeId}:conversation`,
        clipRoots,
      }),
      this.currentPlanComponent.value?.actionHintScope({
        scopeId: `${scopeId}:current-plan`,
        clipRoots,
      }),
    );
  }

  scrollSurfaceScope() {
    if (
      this.hidden ||
      this.shownView !== "conversation" ||
      !this.selectedThreadId ||
      !hasScrollLayoutBox(this)
    ) {
      return emptyScrollSurfaceScope();
    }
    const conversation = this.conversationComponent.value;
    return conversation && hasScrollLayoutBox(conversation)
      ? conversation.scrollSurfaceScope()
      : emptyScrollSurfaceScope();
  }

  keyboardNavigationContexts() {
    const deletionContexts = mergeKeyboardNavigationContexts(
      this.brokenDeleteDialog.value?.keyboardNavigationContexts() ?? [],
      this.forceArchiveDialog.value?.keyboardNavigationContexts() ?? [],
      this.handoffDialog.value?.keyboardNavigationContexts() ?? [],
      this.forkDialog.value?.keyboardNavigationContexts() ?? [],
    );
    if (
      this.hidden ||
      this.shownView !== "conversation" ||
      !this.selectedThreadId
    ) {
      return deletionContexts;
    }
    return mergeKeyboardNavigationContexts(
      deletionContexts,
      this.composerDock.value?.keyboardNavigationContexts(
        `task:${this.selectedThreadId}`,
      ) ?? [],
      this.currentPlanComponent.value?.keyboardNavigationContexts() ?? [],
      this.conversationComponent.value?.keyboardNavigationContexts() ?? [],
    );
  }

  private async openTask(threadId: string) {
    if (!threadId) {
      return null;
    }

    this.initialConversationLoad =
      this.conversationComponent.value?.hasScrollSnapshot(threadId)
        ? null
        : { threadId };
    this.selectedThreadId = threadId;
    this.loading = true;
    this.detailLoadError = null;
    this.draw();
    const outcome = await this.detailSession.open(threadId);
    if (outcome.stale || threadId !== this.selectedThreadId) {
      return null;
    }
    if (outcome.ok) {
      // A conversation whose page follows its Task's details is still opening
      // until that page is drawn.
      if (!this.taskDetail?.historyLoading) {
        this.finishInitialConversationLoad(threadId);
      }
      return outcome.detail ?? this.taskDetail;
    }
    if (outcome.absence) {
      return null;
    }
    this.loading = false;
    this.detailLoadError = (outcome.error ??
      new Error("Task details could not finish loading.")) as TaskResponseError;
    this.draw();
    this.finishInitialConversationLoad(threadId);
    return null;
  }

  private rememberActiveThreadEvents() {
    if (!this.eventsThreadId || this.events.length === 0) {
      return;
    }

    this.eventsByThread.set(this.eventsThreadId, this.events);
  }

  private activateThreadEvents(threadId: string) {
    if (this.eventsThreadId === threadId) {
      return;
    }

    this.rememberActiveThreadEvents();
    this.eventsThreadId = threadId;
    this.events = threadId
      ? [...(this.eventsByThread.get(threadId) ?? [])]
      : [];
  }

  private setThreadEvents(threadId: string, events: TaskEvent[]) {
    const nextEvents = [...events];
    const currentEvents = this.eventsByThread.get(threadId) ?? [];
    // Canonical sync rebuilds JSON records even when their visible state is
    // unchanged. Preserve identity so each child can keep its render boundary.
    const stableEvents = sameStructuredValue(currentEvents, nextEvents)
      ? currentEvents
      : nextEvents;
    this.eventsByThread.set(threadId, stableEvents);
    if (threadId !== this.selectedThreadId) {
      return;
    }
    this.eventsThreadId = threadId;
    this.events = stableEvents;
  }

  private applyTaskStreamSync(message: TaskSyncMessage) {
    const threadId = `${message?.threadId ?? ""}`;
    const detail = message?.detail;
    const preserveReadableDetail =
      !message.error &&
      message.reason === "stream-bootstrap" &&
      !detail?.task &&
      taskDetailThreadId(this.taskDetail) === threadId &&
      Boolean(this.taskDetail?.task);
    const applied = preserveReadableDetail
      ? this.applyTaskStreamBaseline(
          threadId,
          message.revision,
          detail?.eventRevision,
        )
      : this.applyCanonicalTaskDetail(threadId, detail, {
          revision: message.revision,
          resetRevision: message.reason === "stream-bootstrap",
          detailError: message.error,
          updateKind: this.liveConversationUpdateKind(threadId),
        });
    if (!applied) {
      return false;
    }
    return true;
  }

  // A change beside the conversation: the Task's status, title, settings, or
  // context. The conversation is left as it is; its items arrive as events.
  private applyTaskStreamState(message: TaskStateMessage) {
    const threadId = `${message?.threadId ?? ""}`;
    const current = this.taskDetail;
    if (
      threadId !== this.selectedThreadId ||
      !current ||
      taskDetailThreadId(current) !== threadId ||
      !message.task ||
      !this.acceptTaskDetailRevision(threadId, message.revision)
    ) {
      return false;
    }
    const currentTask = current.task;
    const task =
      currentTask && sameStructuredValue(currentTask, message.task)
        ? currentTask
        : message.task;
    if (!isTaskActivelyWorking(task) || !task?.activeTurn?.id) {
      this.interruptStateValue = { loading: false, error: null };
    }
    this.taskDetail = {
      ...current,
      revision: message.revision,
      workspaceAccess: message.workspaceAccess ?? current.workspaceAccess,
      task,
      provider: message.provider,
      permissionMode: message.permissionMode,
      model: message.model,
      reasoningEffort: message.reasoningEffort,
      speed: message.speed,
      context: message.context,
    };
    this.draw();
    this.markDisplayedTaskSeen(threadId, task);
    return true;
  }

  private applyTaskFallbackDetail(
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

  private applyTaskStreamBaseline(
    threadId: string,
    revision: number | undefined,
    eventRevision: number | undefined,
  ) {
    if (threadId !== this.selectedThreadId) {
      return false;
    }
    this.taskDetailRevisionByThread.delete(threadId);
    this.heldTurnChoices.restartRevision(threadId);
    this.projectionFor(threadId).reset();
    this.history.activate(threadId);
    return (
      this.acceptTaskDetailRevision(threadId, revision) &&
      projectionRevision(eventRevision) !== null
    );
  }

  private projectionFor(threadId: string) {
    let projection = this.projectionsByThread.get(threadId);
    if (!projection) {
      projection = new ConversationProjection();
      this.projectionsByThread.set(threadId, projection);
    }
    return projection;
  }

  private applyTaskStreamEvent(message: TaskEventMessage) {
    const threadId = `${message?.threadId ?? ""}`;
    const entry = withEventFileLinks(message?.event, message?.fileLinks);
    if (
      threadId !== this.selectedThreadId ||
      !entry ||
      entry.threadId !== threadId
    ) {
      return;
    }
    const events = this.projectionFor(threadId).delta(
      this.events,
      entry,
      message.eventRevision,
    );
    if (!events) return;
    this.setThreadEvents(threadId, events);
    this.promptSubmissions.observe(threadId, [entry], "stream");
    this.conversationUpdateKind = this.liveConversationUpdateKind(threadId);
    this.draw();
  }

  private applyCanonicalTaskDetail(
    threadId: string,
    detail: TaskDetail | null | undefined,
    {
      revision = detail?.revision,
      resetRevision = false,
      preserveCurrentTask = false,
      historyPage = false,
      historyCursor = null,
      updateKind = "preserve",
      detailError = null,
    }: {
      revision?: number;
      resetRevision?: boolean;
      preserveCurrentTask?: boolean;
      historyPage?: boolean;
      historyCursor?: string | null;
      updateKind?: UpdateKind;
      detailError?: unknown;
    } = {},
  ) {
    if (
      threadId !== this.selectedThreadId ||
      !detail ||
      taskDetailThreadId(detail) !== threadId
    ) {
      return false;
    }
    if (resetRevision) {
      // Session revisions are process-local, so a reconnect after a server
      // restart can authoritatively bootstrap at a lower revision.
      this.taskDetailRevisionByThread.delete(threadId);
      this.heldTurnChoices.restartRevision(threadId);
      this.projectionFor(threadId).reset();
      this.history.activate(threadId);
    }
    const incomingEvents = withDetailFileLinks(
      detail.events ?? [],
      detail.fileLinks,
    );
    const events = this.projectionFor(threadId).snapshot(
      this.eventsByThread.get(threadId) ?? [],
      { ...detail, events: incomingEvents },
    );
    if (!events) return false;
    this.setThreadEvents(threadId, events);
    const acceptMetadata =
      !historyPage && this.acceptTaskDetailRevision(threadId, revision);
    if (!historyPage)
      this.promptSubmissions.observe(threadId, events, "detail");
    const currentTask =
      taskDetailThreadId(this.taskDetail) === threadId
        ? this.taskDetail?.task
        : null;
    const nextTask =
      preserveCurrentTask || !acceptMetadata
        ? (currentTask ?? detail.task)
        : detail.task;
    const stableTask =
      currentTask && sameStructuredValue(currentTask, nextTask)
        ? currentTask
        : nextTask;
    if (!isTaskActivelyWorking(stableTask) || !stableTask?.activeTurn?.id) {
      this.interruptStateValue = { loading: false, error: null };
    }
    if (acceptMetadata || !this.taskDetail) {
      this.taskDetail = { ...detail, task: stableTask };
    }
    // The answer renders once below with its own update kind, so a history
    // change it causes does not render first and move the conversation.
    this.applyingCanonicalDetail = true;
    try {
      this.history.accept(detail, historyCursor, this.events);
    } finally {
      this.applyingCanonicalDetail = false;
    }
    const canonicalError = detailError ? taskResponseError(detailError) : null;
    if (acceptMetadata) {
      this.loading = detail?.syncState === "loading" && !canonicalError;
      this.detailLoadError = canonicalError;
    }
    this.conversationUpdateKind = updateKind;
    this.draw();
    if (!detail.historyLoading) {
      this.finishInitialConversationLoad(threadId);
    }
    this.markDisplayedTaskSeen(threadId, this.taskDetail?.task);
    return true;
  }

  // A Task is seen only while its conversation shows in a visible window. A
  // turn that ends behind a file screen, the terminal, or the folded card
  // stays unseen until the conversation shows.
  private markDisplayedTaskSeen(
    threadId: string,
    task: Task | null | undefined,
  ) {
    if (
      !task?.unseen ||
      taskThreadId(task) !== threadId ||
      this.shownView !== "conversation" ||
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
      this.reportTaskAbsence(threadId, error);
    });
  }

  private acceptTaskDetailRevision(
    threadId: string,
    revision: number | undefined,
  ) {
    const value = Number(revision);
    if (!threadId || !Number.isFinite(value) || value <= 0) {
      return true;
    }
    const current = this.taskDetailRevisionByThread.get(threadId) ?? 0;
    if (value < current) {
      return false;
    }
    this.taskDetailRevisionByThread.set(threadId, value);
    return true;
  }

  private handleStreamStateChange(
    state: TaskTransportState,
    previousState: TaskTransportState,
  ) {
    if (isTaskTransportStale(previousState) || isTaskTransportStale(state)) {
      this.draw();
    }
    this.dispatchEvent(
      new CustomEvent<TaskDetailTransportChangeDetail>(
        TASK_DETAIL_TRANSPORT_CHANGE_EVENT,
        {
          bubbles: true,
          composed: true,
          detail: { state },
        },
      ),
    );
  }

  get streamState() {
    return this.detailSession?.state ?? TASK_TRANSPORT_STATE.IDLE;
  }

  retryStream() {
    if (!this.selectedThreadId) {
      return;
    }
    if (this.loading && !this.taskDetail?.task) {
      void this.openTask(this.selectedThreadId);
      return;
    }
    this.liveUpdates?.retry();
    void this.detailSession.retry();
    this.draw();
  }

  suspendForeground() {
    this.history.deactivate();
    this.detailSession.suspend();
  }

  reconcileVisibleSurface() {
    if (this.shownView === "conversation") {
      this.conversationComponent.value?.reconcileViewportResize();
    }
  }

  /**
   * Shows or hides this Task's conversation in Detail's floating card. While
   * it shows there, the conversation, its Current Plan, and the Composer are
   * as active as on the Conversation screen, and the Task is seen as there.
   */
  setFloatingConversationShown(shown: boolean) {
    if (this.floatingConversationShown === shown) {
      return;
    }
    this.floatingConversationShown = shown;
    this.draw();
    if (shown) {
      this.conversationComponent.value?.reconcileViewportResize();
      this.markDisplayedTaskSeen(this.selectedThreadId, this.taskDetail?.task);
    }
  }

  async recoverForeground(): Promise<TaskDetailOutcome> {
    if (!this.selectedThreadId) {
      return { ok: true, skipped: true };
    }
    const outcome = await this.detailSession.recover();
    const error = outcome.error as TaskResponseError | undefined;
    if (
      !outcome.ok &&
      !outcome.stale &&
      !outcome.absence &&
      error?.code !== INCOMPLETE_TASK_ARCHIVE_CODE
    ) {
      throw outcome.error ?? new Error("Task detail recovery failed.");
    }
    this.markDisplayedTaskSeen(this.selectedThreadId, this.taskDetail?.task);
    return outcome;
  }

  // The open Task is archived or Caffold cannot find it. What it showed
  // closes, whichever of its surfaces was in front, and the notice takes the
  // conversation's place.
  private handleSubjectAbsent() {
    this.endTaskRequests();
    this.absentTaskTitle =
      this.taskDetail?.task?.title ||
      (taskThreadId(this.managedTask) === this.selectedThreadId
        ? this.managedTask?.title
        : "") ||
      this.absentTaskTitle;
    this.taskDetail = null;
    this.loading = false;
    this.detailLoadError = null;
    this.draw();
  }

  // Any request about the open Task that finds it archived or missing says so
  // for the whole conversation, through the conversation session.
  private reportTaskAbsence(threadId: string, error: unknown) {
    const absence = taskAbsence(error);
    if (absence) {
      this.detailSession.subjectGone(threadId, absence);
    }
    return Boolean(absence);
  }

  // Restore from the notice. A Task already restored elsewhere just opens; one
  // deleted meanwhile turns the notice to not found.
  private async restoreAbsentTask() {
    const threadId = this.selectedThreadId;
    if (
      !threadId ||
      this.restoreStateValue.loading ||
      !this.detailSession.absence
    ) {
      return;
    }
    const actionToken = ++this.restoreActionToken;
    this.restoreStateValue = { loading: true, error: null };
    this.draw();
    try {
      const response = await restoreTask(threadId);
      if (actionToken !== this.restoreActionToken) {
        return;
      }
      this.restoreStateValue = { loading: false, error: null };
      this.dispatchEvent(
        new CustomEvent<TaskDetailIntent>(TASK_DETAIL_INTENT_EVENT, {
          bubbles: true,
          composed: true,
          detail: {
            type: "task-restored",
            task: response?.task,
            activeTopPlacement: response?.activeTopPlacement,
          },
        }),
      );
      this.reopenTask(threadId);
    } catch (error) {
      if (actionToken !== this.restoreActionToken) {
        return;
      }
      this.restoreStateValue = { loading: false, error: null };
      if (taskAlreadyActive(error)) {
        this.reopenTask(threadId);
        return;
      }
      if (!this.reportTaskAbsence(threadId, error)) {
        this.restoreStateValue = { loading: false, error: error as Error };
      }
      this.draw();
    }
  }

  // An active Task again: older history starts over, as on a fresh open.
  private reopenTask(threadId: string) {
    this.history.activate(threadId);
    void this.openTask(threadId);
  }

  private async sendFollowUpSubmission(
    composer: CaffoldTaskComposer,
    submission: Partial<ComposerSubmitDetail> = {},
  ) {
    const submissionId = `${submission.submissionId ?? ""}`;
    const threadId =
      `${submission.threadId ?? this.selectedThreadId ?? ""}`.trim();
    const prompt = `${submission.prompt ?? ""}`.trim();
    const attachments = [...(submission.attachments ?? [])];
    if (!submissionId || !threadId || (!prompt && !attachments.length)) {
      composer.resolveSubmission(submissionId, {
        status: "rejected",
        error: new Error("Could not identify this task prompt."),
      });
      return;
    }
    if (
      this.selectedThreadId !== threadId ||
      taskThreadId(this.taskDetail?.task) !== threadId ||
      composer.context.threadId !== threadId ||
      this.composerDock.value?.activeComposer !== composer
    ) {
      composer.resolveSubmission(submissionId, {
        status: "rejected",
        error: new Error(
          "This prompt belongs to a task that is no longer selected.",
        ),
      });
      return;
    }
    if (isTaskTransportStale(this.detailSession.state)) {
      composer.resolveSubmission(submissionId, {
        status: "rejected",
        error: new Error(
          "Caffold server is unavailable. Wait for the task to reconnect.",
        ),
      });
      return;
    }
    if (this.archive.loading) {
      composer.resolveSubmission(submissionId, {
        status: "rejected",
        error: new Error(ARCHIVING),
      });
      return;
    }
    const task = this.taskDetail?.task;
    const options = isTaskActivelyWorking(task)
      ? { activeTurnId: task?.activeTurn?.id ?? null }
      : { ...submission.options, activeTurnId: null };
    await this.promptSubmissions.submit(
      { threadId, prompt, attachments, options },
      (result) => {
        composer.resolveSubmission(submissionId, result);
        this.composerDock.value?.submissionFinished(composer);
      },
    );
  }

  private async interruptSelectedTask() {
    const task = this.taskDetail?.task ?? null;
    if (
      !this.selectedThreadId ||
      this.interruptStateValue.loading ||
      !isTaskActivelyWorking(task) ||
      isTaskTransportStale(this.detailSession.state)
    ) {
      return;
    }

    const actionToken = ++this.interruptActionToken;
    const threadId = this.selectedThreadId;
    this.interruptStateValue = { loading: true, error: null };
    this.syncFollowUpComposer();
    try {
      const { cancelledPrompts, ...detail } = await interruptTask(threadId);
      if (
        actionToken !== this.interruptActionToken ||
        threadId !== this.selectedThreadId
      ) {
        return;
      }
      this.interruptStateValue = { loading: false, error: null };
      this.composerDock.value?.activeComposer?.restoreCancelledPrompts(
        cancelledPrompts,
      );
      if (
        !this.applyCanonicalTaskDetail(threadId, detail, {
          updateKind: "live",
        })
      ) {
        this.syncFollowUpComposer();
        return;
      }
    } catch (error) {
      if (
        actionToken !== this.interruptActionToken ||
        threadId !== this.selectedThreadId
      ) {
        return;
      }
      this.interruptStateValue = { loading: false, error: error as Error };
      if (this.reportTaskAbsence(threadId, error)) {
        return;
      }
      this.syncFollowUpComposer();
    }
  }

  openForceArchiveConfirmation(opener?: Element | null) {
    const target = this.archive.targetFor(this.selectedThreadId);
    if (!target) return;
    this.forceArchiveDialog.value?.openTask(
      {
        ...target,
        title:
          this.taskDetail?.task?.title ||
          this.managedTask?.title ||
          target.threadId,
      },
      opener,
    );
  }

  private forceArchiveConfirmed(event: CustomEvent<ForceArchiveConfirmation>) {
    event.stopPropagation();
    void this.archiveSelectedTask(event.detail);
  }

  async archiveSelectedTask(confirmation?: ForceArchiveConfirmation) {
    const request = this.archive.start(this.selectedThreadId, confirmation);
    if (!request) return;
    const { threadId, expectedWorktreeId } = request;
    this.draw();
    let task: ArchivedTask;
    try {
      task = expectedWorktreeId
        ? await forceArchiveTask(threadId, expectedWorktreeId)
        : await archiveTask(threadId);
    } catch (error) {
      const failure = taskResponseError(
        error,
        "The Task could not be archived.",
      );
      const recovery = this.archive.refuse(request, failure);
      if (!recovery || this.reportTaskAbsence(threadId, failure)) return;
      if (recovery === "detail") {
        this.detailLoadError = failure;
        this.loading = false;
      }
      this.draw();
      return;
    }
    if (!this.archive.succeed(request)) return;
    this.draw();
    this.dispatchEvent(
      new CustomEvent<TaskDetailIntent>(TASK_DETAIL_INTENT_EVENT, {
        bubbles: true,
        composed: true,
        detail: { type: "task-archived", task },
      }),
    );
  }

  // Opens the fork dialog for an idle Task whose agent can fork, starting in
  // the folder New Task would start in from this Task. A linked worktree is
  // the Task's own; its repository's checkout is not.
  openForkDialog(opener: Element | null | undefined, server: ServerPaths) {
    const task = this.taskDetail?.task ?? null;
    if (
      !this.selectedThreadId ||
      this.archive.loading ||
      !["codex", "claude", "grok", "copilot"].includes(
        this.taskDetail?.provider ?? "",
      ) ||
      taskThreadStatusType(task) !== "idle" ||
      isTaskTransportStale(this.detailSession.state)
    ) {
      return;
    }
    this.forkDialog.value?.open(
      {
        taskId: this.selectedThreadId,
        folder: this.newTaskContextPath(),
        worktree: Boolean(task?.worktree?.linked),
        server,
      },
      opener,
    );
  }

  // A fork that failed because its Task is gone shows that instead.
  private forkFailed(event: CustomEvent<TaskForkFailedDetail>) {
    event.stopPropagation();
    const { taskId, error } = event.detail;
    if (
      taskId === this.selectedThreadId &&
      this.reportTaskAbsence(taskId, error)
    ) {
      this.forkDialog.value?.deactivate();
    }
  }

  private openHandoff(provider: string, opener?: HTMLElement | null) {
    const taskId = this.selectedThreadId;
    if (
      !taskId ||
      !this.handoffAvailable() ||
      provider === this.taskDetail?.provider
    )
      return;
    void this.handoffDialog.value?.open(
      {
        taskId,
        cwd: this.activeCwdPath(),
        managed: this.taskDetail?.workspaceAccess?.ownerTaskId === taskId,
        targetProvider: provider,
      },
      opener,
    );
  }

  private handoffAvailable() {
    return (
      this.taskDetail?.workspaceAccess?.mode === "readWrite" &&
      !this.archive.loading &&
      !isTaskActivelyWorking(this.taskDetail.task)
    );
  }

  // The request stays in progress until the Task list has read the pin back,
  // so the popover never shows the state the Task just left.
  async pinSelectedTask(pinned: boolean) {
    if (
      !this.selectedThreadId ||
      this.pinStateValue.loading ||
      this.archive.loading
    ) {
      return;
    }
    const actionToken = ++this.pinActionToken;
    const threadId = this.selectedThreadId;
    this.pinStateValue = { loading: true, error: null };
    this.emitSubjectSnapshot();
    try {
      await (pinned ? pinTask(threadId) : unpinTask(threadId));
      const handoff: TaskPinChangedHandoff = { listed: null };
      this.dispatchEvent(
        new CustomEvent<TaskPinChangedHandoff>("caffold:task-pin-changed", {
          bubbles: true,
          composed: true,
          detail: handoff,
        }),
      );
      await handoff.listed;
      if (actionToken !== this.pinActionToken) {
        return;
      }
      this.pinStateValue = { loading: false, error: null };
    } catch (error) {
      if (actionToken !== this.pinActionToken) {
        return;
      }
      this.pinStateValue = { loading: false, error: error as Error };
    }
    this.emitSubjectSnapshot();
  }

  private async resolveApproval(approvalId: string, decision: string) {
    if (
      !this.selectedThreadId ||
      !approvalId ||
      !decision ||
      isTaskTransportStale(this.detailSession.state)
    ) {
      return;
    }

    const actionToken = ++this.approvalActionToken;
    const threadId = this.selectedThreadId;
    this.conversationComponent.value?.setApprovalError(approvalId, null);
    try {
      const detail = await resolveTaskApproval(threadId, approvalId, decision);
      if (
        actionToken !== this.approvalActionToken ||
        threadId !== this.selectedThreadId
      ) {
        return;
      }
      if (
        !this.applyCanonicalTaskDetail(threadId, detail, {
          updateKind: "live",
        })
      ) {
        return;
      }
    } catch (error) {
      if (
        actionToken !== this.approvalActionToken ||
        threadId !== this.selectedThreadId
      ) {
        return;
      }
      if (this.reportTaskAbsence(threadId, error)) {
        return;
      }
      this.conversationComponent.value?.setApprovalError(
        approvalId,
        error as Error,
      );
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

  // The region draws, then each child is handed what it shows, and the owner
  // hears the open Task's state.
  private draw() {
    this.requestUpdate();
    this.performUpdate();
    this.brokenDeleteDialog.value?.setContext({
      threadId: this.selectedThreadId,
      title:
        taskThreadId(this.managedTask) === this.selectedThreadId
          ? this.managedTask?.title
          : this.taskDetail?.task?.title,
      error: this.detailLoadError,
    });
    const absence = this.detailSession.absence;
    if (absence) {
      this.absenceNotice.value?.setSnapshot({
        absence,
        title: this.absentTaskTitle,
        restoring: this.restoreStateValue.loading,
        error: this.restoreStateValue.error,
      });
    }
    this.syncCurrentPlan();
    this.syncFollowUpComposer();
    this.conversationComponent.value?.setActive(
      this.shownView === "conversation" && this.presentation === "pane",
    );
    if (this.shownView === "conversation") {
      this.syncConversationSnapshot();
    }
    this.emitSubjectSnapshot();
  }

  private emitSubjectSnapshot() {
    this.dispatchEvent(
      new CustomEvent<TaskSubjectSnapshot>("caffold:task-subject-snapshot", {
        bubbles: true,
        composed: true,
        detail: this.detailSnapshot(),
      }),
    );
  }

  // One retained phrase covers both waits of an opening conversation: Task
  // details not yet read, then history not yet read. Staying shown across the
  // two keeps its delay and animation from starting over. It sits over the
  // middle of Detail, so a conversation already on screen while its history
  // is read goes without it.
  private waitsForConversation() {
    if (this.shownView !== "conversation") {
      return false;
    }
    return this.hasReadableTaskDetail()
      ? Boolean(this.taskDetail?.historyLoading) && this.events.length === 0
      : this.loading;
  }

  setMissingSection(sectionId: string) {
    if (this.missingSectionId === sectionId) {
      return;
    }
    this.missingSectionId = sectionId;
    this.requestUpdate();
  }

  setManagedTask(task: { threadId: string; title?: string } | null) {
    this.managedTask = task;
    this.brokenDeleteDialog.value?.setContext({
      threadId: this.selectedThreadId,
      title: task?.title,
      error: this.detailLoadError,
    });
  }

  private readonly composerSubmissionState: CaffoldTaskFollowUpComposerDock["submissionState"] =
    (threadId) => {
      if (this.promptSubmissions.hasPending(threadId)) return "pending";
      const unknown = this.eventsByThread
        .get(threadId)
        ?.some(
          (event) =>
            event?.type === "user_message" &&
            promptSubmissionState(event) ===
              PROMPT_SUBMISSION_STATE.OUTCOME_UNKNOWN,
        );
      return unknown ? PROMPT_SUBMISSION_STATE.OUTCOME_UNKNOWN : null;
    };

  private syncFollowUpComposer() {
    const task = this.taskDetail?.task ?? null;
    const threadId = taskThreadId(task);
    const dock = this.composerDock.value;
    if (!dock) return;
    if (!task || threadId !== this.selectedThreadId) {
      dock.deactivate();
      return;
    }
    const turnChoices = this.heldTurnChoices.forSettings(
      threadId,
      this.taskDetailRevisionByThread.get(threadId),
    );
    dock.show(
      {
        threadId,
        cwd: this.activeCwdPath(),
        readOnly: this.taskDetail?.workspaceAccess?.mode === "readOnly",
        disabled:
          isTaskTransportStale(this.detailSession.state) ||
          Boolean(
            this.taskDetail?.workspaceAccess &&
              this.taskDetail.workspaceAccess.mode !== "readWrite",
          ),
        settingsLocked:
          isTaskActivelyWorking(task) ||
          this.taskDetail?.workspaceAccess?.mode === "readOnly" ||
          turnChoices === "hold",
        allowHandoff: this.handoffAvailable(),
        turnActive: isTaskActivelyWorking(task),
        uploading: this.promptSubmissions.isUploading(threadId),
        interrupting: this.interruptStateValue.loading,
        interruptError: `${
          this.interruptStateValue.error?.message ??
          this.interruptStateValue.error ??
          ""
        }`,
        provider: `${this.taskDetail?.provider ?? ""}`.trim(),
        model: `${this.taskDetail?.model ?? ""}`.trim(),
        effort: `${this.taskDetail?.reasoningEffort ?? ""}`.trim(),
        speed: this.taskDetail?.speed ?? NORMAL_SPEED,
        permissionMode: `${this.taskDetail?.permissionMode ?? ""}`.trim(),
      },
      this.taskDetail?.context,
      turnChoices === "release",
    );
  }

  private syncCurrentPlan() {
    const currentPlan = this.currentPlanComponent.value;
    const task = this.taskDetail?.task ?? null;
    const threadId = taskThreadId(task);
    if (!currentPlan) {
      return;
    }
    currentPlan.setLiveUpdates(this.liveUpdates);
    if (
      this.shownView !== "conversation" ||
      !task ||
      threadId !== this.selectedThreadId
    ) {
      currentPlan.deactivate();
      return;
    }
    currentPlan.setContext({
      threadId,
      cwd: this.currentPlanCwdPath(),
      rootPath: this.selectedTaskContextPath() || this.currentPlanCwdPath(),
    });
  }

  private currentPlanCwdPath() {
    const cwdPath = this.taskDetail?.task?.cwdPath;
    if (typeof cwdPath !== "string") {
      return "";
    }
    return cleanLogicalPath(cwdPath) || ".";
  }

  private isInitialConversationLoadPending(threadId = this.selectedThreadId) {
    return this.initialConversationLoad?.threadId === threadId;
  }

  private liveConversationUpdateKind(threadId = this.selectedThreadId) {
    return this.isInitialConversationLoadPending(threadId) ? "bottom" : "live";
  }

  private finishInitialConversationLoad(threadId: string) {
    if (this.initialConversationLoad?.threadId === threadId) {
      this.initialConversationLoad = null;
    }
  }

  private syncConversationSnapshot() {
    const conversation = this.conversationComponent.value;
    const task = this.taskDetail?.task ?? null;
    if (!conversation) {
      this.conversationUpdateKind = null;
      return;
    }
    if (!task || taskThreadId(task) !== this.selectedThreadId) {
      conversation.setSnapshot({
        threadId: this.selectedThreadId,
        task: null,
        events: [],
        eventsPage: { nextCursor: null },
        loadingOlder: false,
        detailError: null,
        historyError: null,
        transportState: this.detailSession.state,
        updateKind: null,
      });
      this.conversationUpdateKind = null;
      return;
    }
    conversation.setSnapshot({
      threadId: this.selectedThreadId,
      task,
      events: this.events,
      eventsPage: this.eventsPage,
      loadingOlder: this.loadingOlderEvents,
      detailError: isTaskTransportStale(this.detailSession.state)
        ? null
        : this.detailLoadError,
      historyError: this.historyLoadError,
      transportState: this.detailSession.state,
      updateKind: this.conversationUpdateKind,
    });
    this.conversationUpdateKind = null;
  }

  private activeCwdPath() {
    return this.selectedTaskContextPath() || ".";
  }

  selectedTaskContextPath() {
    return cleanLogicalPath(
      this.taskDetail?.task?.worktree?.rootPath ||
        this.taskDetail?.task?.cwdPath ||
        "",
    );
  }

  newTaskContextPath() {
    return taskRepositoryPath(this.taskDetail?.task);
  }

  get taskDetailView() {
    return this.reviewView;
  }

  // The view the Task area draws: the conversation wherever it shows, on the
  // Conversation screen or in the floating card.
  private get shownView(): TaskDetailView {
    return this.floatingConversationShown ? "conversation" : this.reviewView;
  }

  hasSelectedTaskDetail() {
    return Boolean(
      this.selectedThreadId &&
        this.taskDetail?.task?.threadId === this.selectedThreadId,
    );
  }

  private hasReadableTaskDetail() {
    return (
      this.hasSelectedTaskDetail() &&
      !Array.isArray(this.detailLoadError?.allowedActions)
    );
  }

  protected override willUpdate() {
    this.presentation = this.panePresentation();
    const task = this.taskDetail?.task;
    if (this.presentation === "pane" && task) {
      this.pane = { threadId: taskThreadId(task), view: this.shownView };
    }
  }

  protected override updated() {
    if (this.dataset.taskDetailView !== this.reviewView) {
      this.dataset.taskDetailView = this.reviewView;
    }
  }

  override render() {
    const showPane = this.presentation === "pane";
    const notice = this.renderNotice();
    const pane = this.pane;
    const conversation =
      pane &&
      html`<div
        class="task-detail"
        data-thread-id=${pane.threadId}
        data-task-detail-view=${pane.view}
        ?hidden=${!showPane}
      >
        <section
          ${drawn(this.conversationPane)}
          class="task-conversation-pane"
          aria-label="Task conversation"
        >
          <caffold-task-conversation
            ${drawn(this.conversationComponent)}
            @caffold:task-conversation-intent=${this.conversationIntent}
          ></caffold-task-conversation>
          <caffold-task-follow-up-composer-dock
            ${drawn(this.composerDock)}
            .workspaceAccess=${this.taskDetail?.workspaceAccess}
            .unavailableReason=${this.archive.loading ? ARCHIVING : ""}
            .submissionState=${this.composerSubmissionState}
            @caffold:task-composer-submit=${this.composerSubmit}
            @caffold:task-composer-intent=${this.composerIntent}
            @caffold:task-composer-layout-change=${this.composerResized}
            @caffold:task-composer-options-ended=${this.composerOptionsEnded}
          >
            <caffold-task-current-plan
              slot="current-plan" ${drawn(this.currentPlanComponent)}
            ></caffold-task-current-plan>
          </caffold-task-follow-up-composer-dock>
        </section>
      </div>`;
    return html`
      <div class="tasks-detail-region">${
        conversation
          ? html`${conversation}${
              showPane
                ? nothing
                : html`<div class="task-detail-placeholder">${notice}</div>`
            }`
          : notice
      }</div>
      <caffold-loading-text ?hidden=${!this.waitsForConversation()}
        >Loading conversation…</caffold-loading-text
      >
      <caffold-task-force-archive-dialog
        ${drawn(this.forceArchiveDialog)}
        @caffold:task-force-archive-confirmed=${this.forceArchiveConfirmed}
      ></caffold-task-force-archive-dialog>
      <caffold-task-handoff-dialog ${drawn(this.handoffDialog)}></caffold-task-handoff-dialog>
      <caffold-task-fork-dialog
        ${drawn(this.forkDialog)}
        @caffold:task-fork-failed=${this.forkFailed}
      ></caffold-task-fork-dialog>
      <caffold-broken-task-delete-dialog
        ${drawn(this.brokenDeleteDialog)}
        @caffold:task-detail-intent=${this.brokenDeleteIntent}
      ></caffold-broken-task-delete-dialog>
    `;
  }

  // What covers the retained pane while its Task cannot be read.
  private panePresentation(): TaskPanePresentation {
    if (this.detailSession.absence) return "absence";
    const error = this.detailLoadError;
    const readable = this.hasReadableTaskDetail();
    const domain =
      this.reviewView === "git" || this.reviewView === "github"
        ? this.reviewView
        : null;
    if (this.loading && !readable) {
      return domain ? { kind: "domain-loading", domain } : "waiting";
    }
    if (error && !readable) {
      const archive = this.archive.snapshot;
      return {
        kind: "load-error",
        domain,
        error,
        hasMissingSection: Boolean(this.missingSectionId),
        archiving: archive.loading,
        archiveError: archive.error?.message,
      };
    }
    return this.taskDetail?.task ? "pane" : { kind: "select-task" };
  }

  private renderNotice() {
    switch (this.presentation) {
      case "pane":
      case "waiting":
        return nothing;
      case "absence":
        return html`<caffold-task-absence
          ${drawn(this.absenceNotice)}
          @caffold:task-absence-intent=${this.absenceIntent}
        ></caffold-task-absence>`;
      default:
        return html`<caffold-task-detail-notice
          ${drawn(this.detailNotice)}
          .snapshot=${this.presentation}
          @caffold:task-detail-notice-intent=${this.noticeIntent}
        ></caffold-task-detail-notice>`;
    }
  }

  private noticeIntent(event: CustomEvent<TaskDetailNoticeIntent>) {
    event.stopPropagation();
    switch (event.detail.type) {
      case "archive":
        void this.archiveSelectedTask();
        break;
      case "reconnect-section":
        this.openSectionRecovery();
        break;
      case "delete-broken-task":
        this.brokenDeleteDialog.value?.openTask();
        break;
      case "retry-task-detail":
        if (this.selectedThreadId) void this.openTask(this.selectedThreadId);
        break;
    }
  }

  private openSectionRecovery() {
    if (!this.missingSectionId) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<TaskDetailIntent>(TASK_DETAIL_INTENT_EVENT, {
        bubbles: true,
        composed: true,
        detail: {
          type: "domain-route",
          route: {
            kind: "tasks",
            sectionId: this.missingSectionId,
            sectionSurface: "new",
          },
        },
      }),
    );
  }

  private conversationIntent(event: CustomEvent<ConversationIntent>) {
    event.stopPropagation();
    const intent = event.detail;
    switch (intent?.type) {
      case "older-history":
        void this.loadOlderEvents({ retry: intent.retry });
        break;
      case "retry-detail":
        void this.openTask(this.selectedThreadId);
        break;
      case "approval":
        void this.resolveApproval(intent.approvalId, intent.decision);
        break;
      case "suggested-prompt":
        this.composerDock.value?.activeComposer?.appendSuggestedPrompt(
          intent.prompt,
        );
        break;
    }
  }

  private brokenDeleteIntent(event: CustomEvent<BrokenTaskDeleteIntent>) {
    if (event.detail?.type !== "broken-delete-error") {
      return;
    }
    event.stopPropagation();
    this.detailLoadError = event.detail.error as TaskResponseError;
    this.loading = false;
    this.draw();
  }

  private absenceIntent(event: CustomEvent<TaskAbsenceIntent>) {
    event.stopPropagation();
    if (event.detail?.type === "restore") {
      void this.restoreAbsentTask();
    }
  }

  private composerOptionsEnded(
    event: HTMLElementEventMap["caffold:task-composer-options-ended"],
  ) {
    event.stopPropagation();
    this.heldTurnChoices.forget(event.detail.threadId);
  }

  private composerSubmit(event: CustomEvent<ComposerSubmitDetail>) {
    const composer = this.composerDock.value?.composerForEvent(event);
    if (!composer) {
      return;
    }
    event.stopPropagation();
    void this.sendFollowUpSubmission(composer, event.detail).catch((error) => {
      const submissionId = `${event.detail?.submissionId ?? ""}`;
      composer.resolveSubmission(submissionId, {
        status: "rejected",
        error,
      });
    });
  }

  private composerIntent(event: CustomEvent<ComposerIntentDetail>) {
    if (!this.composerDock.value?.composerForEvent(event)) {
      return;
    }
    event.stopPropagation();
    if (event.detail?.type === "handoff") {
      this.openHandoff(event.detail.provider, event.detail.opener);
      return;
    }
    if (event.detail?.type !== "interrupt") return;
    // Stop takes back a message still uploading, and stops the turn as well
    // when one is running.
    this.promptSubmissions.stopUpload(this.selectedThreadId);
    void this.interruptSelectedTask();
  }

  private composerResized(event: Event) {
    if (!this.composerDock.value?.composerForEvent(event)) {
      return;
    }
    event.stopPropagation();
    this.conversationComponent.value?.reconcileViewportResize();
  }
}

function withDetailFileLinks(
  events: TaskEvent[],
  fileLinks: TaskFileLink[] | undefined,
) {
  const linksByEvent = new Map<string, TaskFileLink[]>();
  for (const link of Array.isArray(fileLinks) ? fileLinks : []) {
    const eventId = `${link?.eventId ?? ""}`.trim();
    if (!eventId) {
      continue;
    }
    const links = linksByEvent.get(eventId) ?? [];
    links.push(link);
    linksByEvent.set(eventId, links);
  }
  return events.map(
    (event) =>
      withEventFileLinks(event, linksByEvent.get(`${event?.id ?? ""}`)) ??
      event,
  );
}

function withEventFileLinks(
  event: TaskEvent | null | undefined,
  fileLinks: TaskFileLink[] | undefined,
) {
  if (!event) {
    return null;
  }
  const links = (Array.isArray(fileLinks) ? fileLinks : []).filter(
    (link) =>
      `${link?.eventId ?? ""}` === `${event.id ?? ""}` &&
      `${link?.target ?? ""}` &&
      `${link?.taskRelativePath ?? ""}`,
  );
  return links.length ? { ...event, fileLinks: links } : event;
}

function sameStructuredValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object"
  ) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameStructuredValue(value, right[index]))
    );
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  const rightKeys = Object.keys(rightRecord);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(rightRecord, key) &&
        sameStructuredValue(leftRecord[key], rightRecord[key]),
    )
  );
}

// The surface a route shows for this Task: the conversation, unless the
// route is this Task's and names another of its surfaces.
function taskDetailSurface(
  route: TaskRoute | null | undefined,
  threadId: string,
): TaskDetailView {
  if (route?.threadId !== threadId) {
    return "conversation";
  }
  const domain = routeDomain(route);
  if (domain === "git" || domain === "github") {
    return domain;
  }
  if (route.kind === "tasks" && route.terminal) {
    return "terminal";
  }
  return route.kind === "tasks" && route.review ? "review" : "conversation";
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-detail": CaffoldTaskDetail;
  }

  interface HTMLElementEventMap {
    "caffold:task-subject-snapshot": CustomEvent<TaskSubjectSnapshot>;
    "caffold:task-pin-changed": CustomEvent<TaskPinChangedHandoff>;
  }
}
