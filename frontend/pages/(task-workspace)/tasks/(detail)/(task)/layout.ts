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
  INCOMPLETE_TASK_ARCHIVE_CODE,
  pinTask,
  restoreTask,
  TASK_ABSENCE,
  type Task,
  type TaskDetail,
  type TaskResponseError,
  taskAbsence,
  taskAlreadyActive,
  taskResponseError,
  unpinTask,
} from "#app/api.js";
import { localizedError, message as translate } from "#app/localization.js";
import { routeDomain, routeUrl } from "#app/navigation-routes.js";
import { CAFFOLD_ORIGIN_REACHABLE_EVENT } from "#app/origin-reachability.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import {
  emptyScrollSurfaceScope,
  hasScrollLayoutBox,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./layout.locale.js";
import "#components/loading-text.js";
import type { ComposerSubmission } from "#app/pages/(task-workspace)/components/(conversation)/composer.js";
import "../../components/task-absence.js";
import {
  isTaskActivelyWorking,
  isTaskTransportStale,
  TASK_TRANSPORT_STATE,
  type TaskTransportState,
  taskWorkBlocksArchive,
} from "#app/pages/(task-workspace)/runtime-state.js";
import { cleanLogicalPath } from "#app/pages/(task-workspace)/task-format.js";
import {
  taskDetailId,
  taskIdOf,
} from "#app/pages/(task-workspace)/task-identity.js";
import type {
  CaffoldTaskAbsence,
  TaskAbsenceIntent,
} from "../../components/task-absence.js";
import { taskRepositoryPath } from "../../task-list-model.js";
import "#app/pages/(task-workspace)/components/(conversation)/conversation-pane.js";
import type {
  CaffoldConversationPane,
  ConversationPaneIntent,
} from "#app/pages/(task-workspace)/components/(conversation)/conversation-pane.js";
import "./components/task-detail-notice.js";
import { ConversationState } from "#app/pages/(task-workspace)/components/(conversation)/conversation-pane.js";
import "./components/handoff-dialog.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  type TaskDetailOutcome,
  TaskDetailSession,
} from "#app/pages/(task-workspace)/conversation-session.js";
import type {
  BrokenTaskDeleteIntent,
  TaskDetailIntent,
} from "../task-detail-intent-event.js";
import { TASK_DETAIL_INTENT_EVENT } from "../task-detail-intent-event.js";
import type { TaskDetailTransportChangeDetail } from "../task-detail-transport-change-event.js";
import { TASK_DETAIL_TRANSPORT_CHANGE_EVENT } from "../task-detail-transport-change-event.js";
import type { CaffoldTaskHandoffDialog } from "./components/handoff-dialog.js";
import type {
  CaffoldTaskDetailNotice,
  TaskDetailNoticeIntent,
  TaskDetailNoticeSnapshot,
} from "./components/task-detail-notice.js";
import {
  type ForceArchiveConfirmation,
  TaskArchive,
} from "./layout/archive.js";

import styles from "./layout.css.js";

const ARCHIVING = copy.unavailableWhileTaskArchiving;

// The surface of the open Task that Detail shows.
type TaskDetailView =
  | "conversation"
  | "review"
  | "git"
  | "github"
  | "browser"
  | "terminal";

export type { ForceArchiveConfirmation } from "./layout/archive.js";

type TaskPanePresentation =
  | "pane"
  | "waiting"
  | "absence"
  | TaskDetailNoticeSnapshot;

// The route Detail opened a Task on.
interface TaskRoute {
  kind: string;
  taskId?: string;
  review?: unknown;
  browser?: boolean;
  terminal?: unknown;
}

// A request about the open Task: whether it runs, and why the last one failed.
interface ActionState {
  loading: boolean;
  error: Error | null;
}

// What the Task screen tells its owner about the open Task: the Task once
// read, its live connection, whether it is absent, where it works, and its
// Archive and pin requests.
export interface TaskSubjectSnapshot {
  taskId: string;
  browserPrepared: boolean;
  previewCount: number;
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

/**
 * Owns the open Task's data and actions, its conversation pane, and the
 * notices shown while the Task cannot be read.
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
  // The floating card can show the conversation without changing the route.
  private floatingConversationShown = false;
  private readonly handoffDialog = new DrawnRef<CaffoldTaskHandoffDialog>(this);
  private readonly conversation: ConversationState = new ConversationState({
    pane: () => this.conversationPane.value,
    fileHref: (taskId, { taskRelativePath, line }) =>
      routeUrl({
        kind: "tasks",
        taskId,
        review: true,
        reviewScope: "working",
        reviewNavigator: "files",
        reviewViewer: "source",
        path: taskRelativePath,
        line: line ?? null,
        baseRef: "",
      }),
    draw: () => this.draw(),
    acceptTask: (task) => {
      if (!task.botId) return true;
      this.detailSession.subjectGone(taskIdOf(task), TASK_ABSENCE.NOT_FOUND);
      return false;
    },
    received: (detail, error) => {
      this.detailLoadError = error ? taskResponseError(error) : null;
      this.loading = detail.syncState === "loading" && !this.detailLoadError;
    },
    reportAbsence: (taskId, error) => this.reportTaskAbsence(taskId, error),
    retry: () => void this.loadSelectedTask(),
    visible: () => this.shownView === "conversation",
    cwd: () => this.activeCwdPath(),
    transport: () => this.detailSession.state,
    detailError: () => this.detailLoadError,
    unavailableReason: () => (this.archive.loading ? translate(ARCHIVING) : ""),
    allowHandoff: () => this.handoffAvailable(),
  });
  private readonly metadata = this.conversation.metadata;
  private detailLoadError: TaskResponseError | null = null;
  loading = false;
  private selectedTaskId = "";
  private liveUpdates: WorkspaceLiveUpdates | null = null;
  private managedTask: { taskId: string; title?: string } | null = null;
  private missingSectionId = "";
  private readonly detailSession: TaskDetailSession = new TaskDetailSession({
    subscribe: (taskId, listener) => {
      if (!this.liveUpdates) {
        throw localizedError(copy.workspaceLiveUpdatesAreUnavailable);
      }
      return this.liveUpdates.subscribeTaskDetail(taskId, listener);
    },
    onTaskSync: (message) => this.conversation.applyTaskStreamSync(message),
    onTaskState: (message) => this.conversation.applyTaskStreamState(message),
    onTaskEvent: (message) => this.conversation.applyTaskStreamEvent(message),
    onFallbackDetail: (detail, context) =>
      this.conversation.applyTaskFallbackDetail(detail, context),
    onStateChange: (state, previousState) =>
      this.handleStreamStateChange(state, previousState),
    onSubjectAbsent: () => this.handleSubjectAbsent(),
  });
  private readonly archive = new TaskArchive();
  private pinActionToken = 0;
  private pinStateValue: ActionState = { loading: false, error: null };
  private restoreActionToken = 0;
  private restoreStateValue: ActionState = { loading: false, error: null };
  private absentTaskTitle = "";
  // The conversation pane once drawn: the Task and surface it last showed.
  private pane: { taskId: string; view: TaskDetailView } | null = null;
  private presentation: TaskPanePresentation = "waiting";

  private readonly conversationPane = new DrawnRef<CaffoldConversationPane>(
    this,
  );
  private readonly absenceNotice = new DrawnRef<CaffoldTaskAbsence>(this);
  private readonly detailNotice = new DrawnRef<CaffoldTaskDetailNotice>(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener(
      CAFFOLD_ORIGIN_REACHABLE_EVENT,
      this.conversation.originReachable,
    );
    this.draw();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener(
      CAFFOLD_ORIGIN_REACHABLE_EVENT,
      this.conversation.originReachable,
    );
    this.deactivate();
    this.conversation.disconnect();
  }

  setLiveUpdates(liveUpdates: WorkspaceLiveUpdates | null | undefined) {
    this.performUpdate();
    this.liveUpdates = liveUpdates ?? null;
    this.conversationPane.value?.setLiveUpdates(this.liveUpdates);
  }

  prepare(
    taskId: string | null | undefined,
    options: { preserveLoadedTask?: boolean; route?: TaskRoute | null } = {},
  ) {
    this.performUpdate();
    const targetTaskId = `${taskId ?? ""}`.trim();
    if (!targetTaskId) {
      this.deactivate();
      return;
    }
    if (
      options.preserveLoadedTask &&
      this.selectedTaskId === targetTaskId &&
      taskDetailId(this.metadata.current) === targetTaskId
    ) {
      const wasShown = this.shownView === "conversation";
      this.reviewView = taskDetailSurface(options.route, targetTaskId);
      if (wasShown && this.shownView !== "conversation") {
        this.conversationPane.value?.pauseReading();
      }
      this.detailLoadError = null;
      this.draw();
      return;
    }

    if (this.selectedTaskId !== targetTaskId) {
      this.deactivate();
      this.absentTaskTitle = "";
    }

    this.selectedTaskId = targetTaskId;
    this.reviewView = taskDetailSurface(options.route, targetTaskId);
    this.detailLoadError = null;
    // Activating history draws immediately, so bind the whole Task first.
    this.conversation.activate(targetTaskId);
  }

  async open(
    taskId: string | null | undefined,
    options: { preserveLoadedTask?: boolean; route?: TaskRoute | null } = {},
  ) {
    const targetTaskId = `${taskId ?? ""}`.trim();
    this.prepare(targetTaskId, options);
    if (!targetTaskId) {
      return null;
    }
    if (
      options.preserveLoadedTask &&
      taskDetailId(this.metadata.current) === targetTaskId
    ) {
      this.loading = false;
      this.conversation.markDisplayedTaskSeen(
        targetTaskId,
        this.metadata.current?.task,
      );
      void this.detailSession.attach(targetTaskId);
      return this.metadata.current;
    }
    return await this.loadSelectedTask();
  }

  adoptCreatedDetail(
    detail: TaskDetail | null | undefined,
    submission?: Partial<ComposerSubmission> | null,
  ) {
    const taskId = taskDetailId(detail);
    if (!taskId || !detail?.task) {
      return false;
    }

    // Creation hands Detail a new Task before its route opens. Bind that Task
    // through the ordinary identity transition so no request or pagination
    // state from the previously selected Task can be applied to it.
    this.prepare(taskId);
    if (
      !this.conversation.applyCanonicalTaskDetail(taskId, detail, {
        resetRevision: true,
        updateKind: "bottom",
      })
    ) {
      return false;
    }
    if (
      submission &&
      (this.selectedTaskId !== taskId ||
        !this.conversationPane.value?.adoptSubmission(taskId, submission))
    ) {
      return false;
    }
    void this.detailSession.attach(taskId);
    return true;
  }

  deactivate({ retainComposerDom = false } = {}) {
    this.endTaskRequests();
    this.handoffDialog.value?.deactivate();
    this.detailNotice.value?.deactivate();
    this.restoreActionToken += 1;
    this.restoreStateValue = { loading: false, error: null };
    this.detailSession.deactivate();
    this.conversationPane.value?.deactivate({ retainComposerDom });
  }

  // Ends the open Task's requests, including older history and Task actions.
  private endTaskRequests() {
    this.conversation.leave();
    this.archive.leave();
    this.pinActionToken += 1;
    this.pinStateValue = { loading: false, error: null };
  }

  currentDetail() {
    return this.metadata.current;
  }

  detailSnapshot(): TaskSubjectSnapshot {
    const task = this.metadata.current?.task ?? null;
    return {
      taskId: this.selectedTaskId,
      task: task && taskIdOf(task) === this.selectedTaskId ? task : null,
      transportState: this.detailSession.state,
      absent: Boolean(this.detailSession.absence),
      contextPath: this.activeCwdPath(),
      provider: `${this.metadata.current?.provider ?? ""}`.trim(),
      archiveState: this.archive.snapshot,
      browserPrepared: Boolean(this.metadata.current?.browserPrepared),
      previewCount: this.metadata.current?.previewCount ?? 0,
      workspaceAccess: this.metadata.current?.workspaceAccess,
      pinState: this.pinStateValue,
    };
  }

  actionHintScope() {
    const scopeId = `task:${this.selectedTaskId}`;
    const own = mergeActionHintScopes({
      mutationRoots: [this, this.renderRoot],
    });
    if (this.hidden || !this.selectedTaskId) {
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
    return mergeActionHintScopes(
      own,
      this.handoffDialog.value?.actionHintScope(),
      pane.actionHintScope(scopeId, this),
    );
  }

  scrollSurfaceScope() {
    if (
      this.hidden ||
      this.shownView !== "conversation" ||
      !this.selectedTaskId ||
      !hasScrollLayoutBox(this)
    ) {
      return emptyScrollSurfaceScope();
    }
    return (
      this.conversationPane.value?.scrollSurfaceScope() ??
      emptyScrollSurfaceScope()
    );
  }

  keyboardNavigationContexts() {
    const notice = this.detailNotice.value;
    if (notice) return notice.keyboardNavigationContexts();
    if (
      this.hidden ||
      this.shownView !== "conversation" ||
      !this.selectedTaskId
    ) {
      return [];
    }
    return [
      ...(this.handoffDialog.value?.keyboardNavigationContexts() ?? []),
      ...(this.conversationPane.value?.keyboardNavigationContexts(
        `task:${this.selectedTaskId}`,
      ) ?? []),
    ];
  }

  private async loadSelectedTask() {
    const taskId = this.selectedTaskId;
    if (!taskId) {
      return null;
    }

    this.conversation.beginRead(taskId);
    this.loading = true;
    this.detailLoadError = null;
    this.draw();
    const outcome = await this.detailSession.open(taskId);
    if (outcome.stale || taskId !== this.selectedTaskId) {
      return null;
    }
    if (outcome.ok) {
      // A conversation whose page follows its Task's details is still opening
      // until that page is drawn.
      if (!this.metadata.current?.historyLoading) {
        this.conversation.finishInitialConversationLoad(taskId);
      }
      return outcome.detail ?? this.metadata.current;
    }
    if (outcome.absence) {
      return null;
    }
    this.loading = false;
    this.detailLoadError = (outcome.error ??
      localizedError(
        copy.taskDetailsCouldNotFinishLoading,
      )) as TaskResponseError;
    this.draw();
    this.conversation.finishInitialConversationLoad(taskId);
    return null;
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
    if (!this.selectedTaskId) {
      return;
    }
    if (this.loading && !this.metadata.current?.task) {
      void this.loadSelectedTask();
      return;
    }
    this.liveUpdates?.retry();
    void this.detailSession.retry();
    this.draw();
  }

  suspendForeground() {
    this.conversation.suspend();
    this.detailSession.suspend();
  }

  reconcileVisibleSurface() {
    if (this.shownView === "conversation") {
      this.conversationPane.value?.reconcileViewportResize();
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
      this.conversationPane.value?.reconcileViewportResize();
      this.conversation.markDisplayedTaskSeen(
        this.selectedTaskId,
        this.metadata.current?.task,
      );
    }
  }

  async recoverForeground(): Promise<TaskDetailOutcome> {
    if (!this.selectedTaskId) {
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
      throw outcome.error ?? localizedError(copy.taskDetailRecoveryFailed);
    }
    this.conversation.markDisplayedTaskSeen(
      this.selectedTaskId,
      this.metadata.current?.task,
    );
    return outcome;
  }

  // The open Task is archived or Caffold cannot find it. What it showed
  // closes, whichever of its surfaces was in front, and the notice takes the
  // conversation's place.
  private handleSubjectAbsent() {
    this.endTaskRequests();
    this.absentTaskTitle =
      this.metadata.current?.task?.title ||
      (taskIdOf(this.managedTask) === this.selectedTaskId
        ? this.managedTask?.title
        : "") ||
      this.absentTaskTitle;
    this.metadata.clear();
    this.loading = false;
    this.detailLoadError = null;
    this.draw();
  }

  // Any request about the open Task that finds it archived or missing says so
  // for the whole conversation, through the conversation session.
  reportTaskAbsence(taskId: string, error: unknown) {
    const absence = taskAbsence(error);
    if (absence) {
      this.detailSession.subjectGone(taskId, absence);
    }
    return Boolean(absence);
  }

  // Restore from the notice. A Task already restored elsewhere just opens; one
  // deleted meanwhile turns the notice to not found.
  private async restoreAbsentTask() {
    const taskId = this.selectedTaskId;
    if (
      !taskId ||
      this.restoreStateValue.loading ||
      !this.detailSession.absence
    ) {
      return;
    }

    const actionToken = ++this.restoreActionToken;
    this.restoreStateValue = { loading: true, error: null };
    this.draw();
    try {
      const response = await restoreTask(taskId);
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
      this.reopenSelectedTask();
    } catch (error) {
      if (actionToken !== this.restoreActionToken) {
        return;
      }
      this.restoreStateValue = { loading: false, error: null };
      if (taskAlreadyActive(error)) {
        this.reopenSelectedTask();
        return;
      }
      if (!this.reportTaskAbsence(taskId, error)) {
        this.restoreStateValue = { loading: false, error: error as Error };
      }
      this.draw();
    }
  }

  // An active Task again: older history starts over, as on a fresh open.
  private reopenSelectedTask() {
    this.conversation.activate(this.selectedTaskId);
    void this.loadSelectedTask();
  }

  async archiveSelectedTask(confirmation?: ForceArchiveConfirmation) {
    if (taskWorkBlocksArchive(this.metadata.current?.task)) return;
    const request = this.archive.start(this.selectedTaskId, confirmation);
    if (!request) return;
    const { taskId, expectedWorktreeId } = request;

    this.draw();
    let task: ArchivedTask;
    try {
      task = expectedWorktreeId
        ? await forceArchiveTask(taskId, expectedWorktreeId)
        : await archiveTask(taskId);
    } catch (error) {
      const failure = taskResponseError(
        error,
        localizedError(copy.taskCouldNotBeArchived),
      );
      const recovery = this.archive.refuse(request, failure);
      if (!recovery || this.reportTaskAbsence(taskId, failure)) return;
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

  private handoffAvailable() {
    const detail = this.metadata.current;
    return (
      detail?.workspaceAccess?.mode === "readWrite" &&
      !this.archive.loading &&
      !isTaskActivelyWorking(detail.task) &&
      !(detail.workspaceAccess.ownerTaskId && detail.task?.backgroundWork)
    );
  }

  // The request stays in progress until the Task list has read the pin back,
  // so the popover never shows the state the Task just left.
  async pinSelectedTask(pinned: boolean) {
    if (
      !this.selectedTaskId ||
      this.pinStateValue.loading ||
      this.archive.loading
    ) {
      return;
    }

    const actionToken = ++this.pinActionToken;
    const taskId = this.selectedTaskId;
    this.pinStateValue = { loading: true, error: null };
    this.emitSubjectSnapshot();
    try {
      await (pinned ? pinTask(taskId) : unpinTask(taskId));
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

  // Draw the Task, hand the pane its snapshot, then publish the Task to Detail.
  private draw() {
    this.requestUpdate();
    this.performUpdate();
    const absence = this.detailSession.absence;
    if (absence) {
      this.absenceNotice.value?.setSnapshot({
        absence,
        title: this.absentTaskTitle,
        restoring: this.restoreStateValue.loading,
        error: this.restoreStateValue.error,
      });
    }

    const active = this.presentation === "pane";
    this.conversation.present(
      active,
      this.selectedTaskContextPath(),
      this.liveUpdates,
    );
    this.handoffDialog.value?.retainFor(
      active && this.shownView === "conversation"
        ? this.selectedTaskId
        : undefined,
    );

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
      ? this.conversation.waitingForHistory
      : this.loading;
  }

  setMissingSection(sectionId: string) {
    if (this.missingSectionId === sectionId) {
      return;
    }
    this.missingSectionId = sectionId;
    this.requestUpdate();
  }

  setManagedTask(task: { taskId: string; title?: string } | null) {
    this.managedTask = task;
    this.requestUpdate();
  }

  private activeCwdPath() {
    return this.selectedTaskContextPath() || ".";
  }

  selectedTaskContextPath() {
    return cleanLogicalPath(
      this.metadata.current?.task?.worktree?.rootPath ||
        this.metadata.current?.task?.cwdPath ||
        "",
    );
  }

  newTaskContextPath() {
    return taskRepositoryPath(this.metadata.current?.task);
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
      this.selectedTaskId &&
        this.metadata.current?.task?.taskId === this.selectedTaskId,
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
    const task = this.metadata.current?.task;
    if (this.presentation === "pane" && task) {
      this.pane = { taskId: taskIdOf(task), view: this.shownView };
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
        data-task-id=${pane.taskId}
        data-task-detail-view=${pane.view}
        ?hidden=${!showPane}
      >
        <caffold-conversation-pane
          ${drawn(this.conversationPane)}
          @caffold:conversation-pane-intent=${this.paneIntent}
          @caffold:composer-options-ended=${this.composerOptionsEnded}
        ></caffold-conversation-pane>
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
      <caffold-task-handoff-dialog ${drawn(this.handoffDialog)}></caffold-task-handoff-dialog>
      <caffold-loading-text ?hidden=${!this.waitsForConversation()}
        >${translate(copy.loadingConversation)}</caffold-loading-text
      >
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
        taskId: this.selectedTaskId,
        title:
          taskIdOf(this.managedTask) === this.selectedTaskId
            ? this.managedTask?.title
            : this.metadata.current?.task?.title,
        domain,
        error,
        hasMissingSection: Boolean(this.missingSectionId),
        archiving: archive.loading,
        archiveError: archive.error?.message,
      };
    }
    return this.metadata.current?.task ? "pane" : { kind: "select-task" };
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
          @caffold:task-detail-intent=${this.brokenDeleteIntent}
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
      case "retry-task-detail":
        void this.loadSelectedTask();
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

  private paneIntent(event: CustomEvent<ConversationPaneIntent>) {
    if (event.detail.type === "handoff") {
      event.stopPropagation();
      const { provider, opener } = event.detail;
      if (this.handoffAvailable())
        void this.handoffDialog.value?.open(
          {
            taskId: this.selectedTaskId,
            cwd: this.activeCwdPath(),
            managed:
              this.metadata.current?.workspaceAccess?.ownerTaskId ===
              this.selectedTaskId,
            targetProvider: provider,
          },
          opener,
        );
      return;
    }
    this.conversation.paneIntent(event);
  }

  private composerOptionsEnded(
    event: HTMLElementEventMap["caffold:composer-options-ended"],
  ) {
    this.conversation.composerOptionsEnded(event);
  }

  private brokenDeleteIntent(event: CustomEvent<BrokenTaskDeleteIntent>) {
    if (event.detail?.type !== "broken-delete-error") {
      return;
    }
    event.stopPropagation();
    if (event.detail.taskId !== this.selectedTaskId) return;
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
}

// The surface a route shows for this Task: the conversation, unless the
// route is this Task's and names another of its surfaces.
function taskDetailSurface(
  route: TaskRoute | null | undefined,
  taskId: string,
): TaskDetailView {
  if (route?.taskId !== taskId) {
    return "conversation";
  }
  const domain = routeDomain(route);
  if (domain === "git" || domain === "github") {
    return domain;
  }
  if (route.browser) {
    return "browser";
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
