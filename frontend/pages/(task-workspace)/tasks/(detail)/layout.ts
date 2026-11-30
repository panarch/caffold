import { html } from "lit";
import { customElement } from "lit/decorators.js";
import type { ActionHintScope } from "#app/action-hint-scope.js";
import {
  emptyActionHintScope,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { TaskDetail } from "#app/api.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import {
  type ParsedRoute,
  routeDomain,
  routeMode,
  routeUrl,
  sectionDetailRoute,
} from "#app/navigation-routes.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import type { TaskStoreStatusSnapshot } from "#app/pages/(task-workspace)/task-store-status.js";
import {
  emptyScrollSurfaceScope,
  mergeScrollSurfaceScopes,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type { ComposerSubmission } from "../components/composer.js";
import type { ServerPaths } from "../components/directory-path.js";
import {
  type TaskTransportState,
  taskThreadStatusType,
} from "../runtime-state.js";
import { cleanLogicalPath } from "../task-format.js";
import {
  type ListedTask,
  taskDetailThreadId,
  taskThreadId,
} from "../task-list-model.js";
import "./(git)/layout.js";
import type { CaffoldTaskGitLayout } from "./(git)/layout.js";
import "./(github)/layout.js";
import type { CaffoldTaskGithubLayout } from "./(github)/layout.js";
import "./(section)/layout.js";
import type {
  CaffoldSectionDetail,
  DetailSection,
} from "./(section)/layout.js";
import type { TaskSummaryIntent } from "./(task)/components/summary.js";
import "./(task)/layout.js";
import type {
  CaffoldTaskDetail,
  TaskSubjectSnapshot,
} from "./(task)/layout.js";
import "./components/floating-conversation.js";
import type {
  CaffoldTaskDetailFloatingConversation,
  FloatingConversationChangeDetail,
  FloatingConversationPresentation,
} from "./components/floating-conversation.js";
import type { GitMenuIntent } from "./components/git-menu.js";
import "./components/header.js";
import type {
  CaffoldDetailHeader,
  DetailHeaderSnapshot,
} from "./components/header.js";
import "./terminal/page.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { SegmentedControlIntentDetail } from "#components/segmented-control.js";
import type { RequestGitRouteDetail } from "./(git)/layout.js";
import type { RequestGithubRouteDetail } from "./(github)/layout.js";
import {
  isReviewViewer,
  type TaskReviewRouteIntentDetail,
} from "./(review)/layout.js";
import type { GitHubShortcutIntent } from "./(section)/components/github-shortcuts.js";
import { ReviewCache } from "./layout/review-cache.js";
import { DetailSubject } from "./layout/subject.js";
import { TerminalNavigation } from "./layout/terminal-navigation.js";
import type { TaskDetailIntent } from "./task-detail-intent-event.js";
import { TASK_DETAIL_INTENT_EVENT } from "./task-detail-intent-event.js";
import type { TaskDetailTransportChangeDetail } from "./task-detail-transport-change-event.js";
import { TASK_DETAIL_TRANSPORT_CHANGE_EVENT } from "./task-detail-transport-change-event.js";
import type {
  CaffoldTerminalPage,
  TerminalPageStateDetail,
} from "./terminal/page.js";

import styles from "./layout.css.js";

// How Tasks presents the route: a screen that shows a file, or one to read.
export type DetailPresentation = "code" | "reading";

// What Tasks hands a Task's Detail with its route.
interface TaskOpenOptions {
  preserveLoadedTask?: boolean;
  route?: ParsedRoute | null;
  presentation?: DetailPresentation;
}

type RepositoryRoute = Pick<
  ParsedRoute,
  "kind" | "baseRef" | "headRef" | "page" | "sha" | "number" | "files" | "path"
>;

// The fields a Section route request names; the Section route builder reads
// each and fills in the rest.
type SectionRouteRequest = Record<string, unknown> & {
  sectionId?: string | null;
};

/**
 * The detail half of Tasks: one subject, a Task or a Section, with its header
 * and the surfaces it shares between them, Integrated Review, Git, GitHub,
 * and the terminal.
 *
 * The Tasks layout binds a subject here and reads it right after, so it draws
 * at once. Each subject's Review is kept apart and moved into its slot, and
 * Git and GitHub are made once into theirs; the header and the slots show
 * what the subject and its route say.
 */
@customElement("caffold-detail-layout")
export class CaffoldDetailLayout extends CaffoldElement {
  static override styles = styles;

  private readonly subject = new DetailSubject();
  private presentation: DetailPresentation = "reading";
  private serverPaths: ServerPaths = {};
  private sharedDomainContextKey = "";
  private lastRepositoryRouteUrl = "";
  private transportAvailable = true;
  private taskStoreStatusSnapshot: TaskStoreStatusSnapshot | null = null;
  private liveUpdates: WorkspaceLiveUpdates | null = null;
  private readonly terminalNavigation = new TerminalNavigation();
  private readonly header = new DrawnRef<CaffoldDetailHeader>(this);
  private readonly taskDetail = new DrawnRef<CaffoldTaskDetail>(this);
  private readonly floatingConversation =
    new DrawnRef<CaffoldTaskDetailFloatingConversation>(this);
  private readonly sectionDetail = new DrawnRef<CaffoldSectionDetail>(this);
  private readonly reviewSlot = new DrawnRef<HTMLDivElement>(this);
  private readonly reviews = new ReviewCache(this.reviewSlot);
  private readonly gitSlot = new DrawnRef<HTMLDivElement>(this);
  private readonly githubSlot = new DrawnRef<HTMLDivElement>(this);
  private readonly terminalPage = new DrawnRef<CaffoldTerminalPage>(this);

  override connectedCallback() {
    super.connectedCallback();
    this.performUpdate();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
    this.reviews.clear();
    this.gitLayout()?.remove();
    this.githubLayout()?.remove();
  }

  setLiveUpdates(liveUpdates: WorkspaceLiveUpdates | null | undefined) {
    this.performUpdate();
    this.liveUpdates = liveUpdates ?? null;
    this.taskDetail.value?.setLiveUpdates(this.liveUpdates);
    this.gitLayout()?.setLiveUpdates(this.liveUpdates);
    this.reviews.setLiveUpdates(this.liveUpdates);
  }

  prepare(threadId: string, options: TaskOpenOptions = {}) {
    this.performUpdate();
    if (!this.bindTask(threadId, options)) return;
    this.taskDetail.value?.prepare(threadId, options);
  }

  async open(threadId: string, options: TaskOpenOptions = {}) {
    this.performUpdate();
    if (!this.bindTask(threadId, options)) return null;
    return this.taskDetail.value?.open(threadId, options);
  }

  adoptCreatedDetail(
    detail: TaskDetail | null | undefined,
    submission?: Partial<ComposerSubmission> | null,
  ) {
    this.performUpdate();
    const threadId = taskDetailThreadId(detail);
    const child = this.taskDetail.value;
    if (
      !child ||
      !detail?.task ||
      !threadId.trim() ||
      taskThreadId(detail.task) !== threadId
    )
      return false;
    this.bindTask(threadId);
    return child.adoptCreatedDetail(detail, submission);
  }

  prepareSection(
    section: DetailSection | null | undefined,
    route: SectionRouteRequest | null | undefined,
  ) {
    this.performUpdate();
    const previous = this.subjectKind;
    const rebind =
      previous === "section" && !this.subject.matchesSection(section);
    if (!section || !this.subject.selectSection(section, route)) {
      this.deactivate();
      return false;
    }
    this.leavePreviousSubject(previous);
    if (rebind) this.deactivateSectionSurfaces();
    this.terminalNavigation.followRoute(this.subject.route);
    this.sectionDetail.value?.setSection(this.subject.section);
    this.sectionDetail.value?.setTransportAvailable(this.transportAvailable);
    this.sectionDetail.value?.setTaskStoreStatusSnapshot(
      this.taskStoreStatusSnapshot,
    );
    this.syncSectionPresentation();
    return true;
  }

  async openSection(
    section: DetailSection | null | undefined,
    route: SectionRouteRequest | null | undefined,
  ) {
    if (!this.prepareSection(section, route) || !this.subject.section) {
      return null;
    }
    const surface = this.subject.route?.sectionSurface;
    if (
      !this.subject.section.repository &&
      surface !== "new" &&
      surface !== "terminal"
    ) {
      this.requestSectionRoute(
        { sectionId: this.subject.section.id },
        { correction: true },
      );
      return this.subject.section;
    }
    await this.activateSharedSurface();
    return section;
  }

  sectionContextMatches(section: DetailSection | null | undefined) {
    return this.subject.matchesSection(section);
  }

  updateSection(section: DetailSection) {
    if (!this.subject.updateSection(section)) return false;
    this.sectionDetail.value?.setSection(section);
    this.githubLayout()?.setContext({
      composerSettings: section.composerSettings ?? null,
    });
    return true;
  }

  setManagedTask(
    task: ListedTask | null | undefined,
    { repository = false, pinned = false, missingSectionId = "" } = {},
  ) {
    this.performUpdate();
    this.taskDetail.value?.setMissingSection(missingSectionId);
    const listed = task ? { task, repository, pinned } : null;
    if (this.subject.setListedTask(listed)) {
      this.taskDetail.value?.setManagedTask(task ?? null);
      this.syncTaskPresentation();
    }
  }

  deactivate(options: { retainComposerDom?: boolean } = {}) {
    if (!this.hasUpdated) {
      return;
    }
    const previous = this.subjectKind;
    this.subject.release();
    this.terminalNavigation.followRoute(null);
    if (previous === "task") {
      this.floatingConversation.value?.fold();
    }
    this.leavePreviousSubject(previous, options);
    this.requestUpdate();
  }

  suspendForeground() {
    if (this.subjectKind === "task") {
      this.taskDetail.value?.suspendForeground();
    }
    if (this.subjectKind === "section") {
      this.sectionDetail.value?.deactivate();
    }
    this.terminalPage.value?.suspendForeground();
  }

  recoverForeground() {
    if (
      this.subjectKind === "section" &&
      this.subject.presentedSurface === "new"
    ) {
      this.sectionDetail.value?.activate();
    }
    const task =
      this.subjectKind === "task"
        ? this.taskDetail.value?.recoverForeground()
        : null;
    const terminal =
      this.subject.presentedSurface === "terminal"
        ? this.terminalPage.value?.recoverForeground()
        : null;
    if (!terminal) {
      return task;
    }
    return Promise.all([task, terminal]).then(
      ([result]) => result ?? { ok: true },
    );
  }

  currentDetail() {
    return this.taskDetail.value?.currentDetail() ?? null;
  }

  hasSelectedTaskDetail() {
    return Boolean(this.subject.canonicalTask);
  }

  hasSelectedDetail() {
    return Boolean(this.subject.section) || this.hasSelectedTaskDetail();
  }

  get subjectKind() {
    return this.subject.kind;
  }

  newTaskContextPath() {
    return this.subjectKind === "task"
      ? (this.taskDetail.value?.newTaskContextPath() ?? "")
      : (this.sectionDetail.value?.selectedContextPath() ?? "");
  }

  get taskDetailView() {
    return this.subjectKind === "task"
      ? (this.taskDetail.value?.taskDetailView ?? "conversation")
      : (this.subject.route?.sectionSurface ?? "new");
  }

  get streamState(): TaskTransportState | "inactive" | undefined {
    const terminal =
      this.subject.presentedSurface === "terminal"
        ? this.terminalPage.value?.transportState
        : null;
    if (terminal === "unavailable" || this.subjectKind !== "task") {
      return terminal ?? "inactive";
    }
    return this.taskDetail.value?.streamState;
  }

  setServerPaths(server: ServerPaths) {
    this.serverPaths = { ...server };
    this.sectionDetail.value?.setServerPaths(server);
  }

  setTransportAvailable(available: boolean) {
    this.transportAvailable = Boolean(available);
    this.sectionDetail.value?.setTransportAvailable(this.transportAvailable);
  }

  setTaskStoreStatusSnapshot(snapshot: TaskStoreStatusSnapshot | null) {
    this.taskStoreStatusSnapshot = snapshot ?? null;
    this.sectionDetail.value?.setTaskStoreStatusSnapshot(
      this.taskStoreStatusSnapshot,
    );
  }

  // The start pane of the code surface on screen: Integrated Review's
  // navigator or the file tree of Git or GitHub. The terminal has none, so the
  // corner toggle keeps its place there but cannot open anything.
  sidePane() {
    this.performUpdate();
    if (!this.subject.identityKey || this.hidden) {
      return null;
    }
    const surface = this.subject.presentedSurface;
    if (surface === "terminal") {
      return {
        label: "side panel",
        beside: true,
        collapsible: false,
        collapsed: true,
        setCollapsed: () => {},
      };
    }
    return this.fileSurfaceLayout(surface)?.sidePane() ?? null;
  }

  // Where Escape takes focus from a field being edited in Detail. The open
  // floating card keeps it on its header, so a second Escape folds the card;
  // anywhere else Tasks decides.
  editingEscapeTarget(editable: Element | null) {
    return (
      this.floatingConversation.value?.editingEscapeTarget(editable) ?? null
    );
  }

  actionHintScope(): ActionHintScope {
    const identityKey = this.subject.identityKey;
    if (!identityKey || this.hidden) {
      return emptyActionHintScope();
    }
    const surface = this.subject.presentedSurface;
    let activeChildScope: ActionHintScope | null | undefined = null;
    let blocked = false;
    if (this.subjectKind === "task" && surface === "conversation") {
      const taskDetail = this.taskDetail.value;
      if (taskDetail && !taskDetail.hidden) {
        blocked = Boolean(taskDetail.loading);
        activeChildScope = taskDetail.actionHintScope();
      }
    } else if (this.subjectKind === "section" && surface === "new") {
      const sectionDetail = this.sectionDetail.value;
      if (sectionDetail && !sectionDetail.hidden) {
        activeChildScope = sectionDetail.actionHintScope();
      }
    } else if (surface === "terminal") {
      activeChildScope = this.terminalPage.value?.actionHintScope({
        scopeId: `detail:${identityKey}`,
        clipRoots: [this],
      });
    } else {
      activeChildScope = this.fileSurfaceLayout(surface)?.actionHintScope();
    }
    return mergeActionHintScopes(
      { blocked, targets: [], mutationRoots: [], scrollRoots: [] },
      this.header.value?.actionHintScope({
        scopeId: `detail:${identityKey}`,
        clipRoots: [this],
      }),
      activeChildScope,
      this.floatingConversationActionHints(identityKey),
    );
  }

  keyboardNavigationContexts() {
    const identityKey = this.subject.identityKey;
    if (!identityKey || this.hidden) {
      return [];
    }
    const scopeId = `detail:${identityKey}`;
    const surface = this.subject.presentedSurface;
    let activeChild: ReturnType<typeof mergeKeyboardNavigationContexts> = [];
    if (this.subjectKind === "task" && surface === "conversation") {
      const taskDetail = this.taskDetail.value;
      activeChild =
        taskDetail && !taskDetail.hidden && !taskDetail.loading
          ? taskDetail.keyboardNavigationContexts()
          : [];
    } else if (this.subjectKind === "section" && surface === "new") {
      const sectionDetail = this.sectionDetail.value;
      activeChild =
        sectionDetail && !sectionDetail.hidden
          ? sectionDetail.keyboardNavigationContexts()
          : [];
    } else {
      activeChild =
        this.fileSurfaceLayout(surface)?.keyboardNavigationContexts() ?? [];
    }
    return mergeKeyboardNavigationContexts(
      this.header.value?.keyboardNavigationContexts({ scopeId }) ?? [],
      activeChild,
      this.openFloatingConversation()?.keyboardNavigationContexts() ?? [],
    );
  }

  scrollSurfaceScope() {
    if (!this.subject.identityKey || this.hidden) {
      return emptyScrollSurfaceScope();
    }
    const surface = this.subject.presentedSurface;
    if (this.subjectKind === "task" && surface === "conversation") {
      const taskDetail = this.taskDetail.value;
      return taskDetail && !taskDetail.hidden && !taskDetail.loading
        ? taskDetail.scrollSurfaceScope()
        : emptyScrollSurfaceScope();
    }
    if (this.subjectKind === "section" && surface === "new") {
      const sectionDetail = this.sectionDetail.value;
      return sectionDetail && !sectionDetail.hidden
        ? sectionDetail.scrollSurfaceScope()
        : emptyScrollSurfaceScope();
    }
    if (surface === "terminal") {
      return emptyScrollSurfaceScope();
    }
    return mergeScrollSurfaceScopes(
      this.fileSurfaceLayout(surface)?.scrollSurfaceScope(),
      this.openFloatingConversation()?.scrollSurfaceScope(),
    );
  }

  private fileSurfaceLayout(surface: string) {
    switch (surface) {
      case "review":
        return this.reviews.active;
      case "git":
        return this.gitLayout();
      case "github":
        return this.githubLayout();
      default:
        return null;
    }
  }

  // The floating conversation's controls next to the screen that shows a
  // file, with the conversation itself while its card is open.
  private floatingConversationActionHints(identityKey: string) {
    const floating = this.floatingConversation.value;
    if (!floating?.floating) {
      return null;
    }
    return mergeActionHintScopes(
      floating.actionHintScope({
        scopeId: `detail:${identityKey}:floating-conversation`,
        clipRoots: [this],
      }),
      this.openFloatingConversation()?.actionHintScope(),
    );
  }

  // Task Detail while its conversation is open in the floating card.
  private openFloatingConversation() {
    const taskDetail = this.taskDetail.value;
    return this.floatingConversation.value?.open &&
      taskDetail &&
      !taskDetail.loading
      ? taskDetail
      : null;
  }

  // Where the Task's conversation shows: as the Conversation screen, floating
  // over a screen that shows a file other than the terminal, or nowhere.
  private conversationPresentation(): FloatingConversationPresentation {
    if (this.subjectKind !== "task") {
      return "hidden";
    }
    const surface = this.subject.presentedSurface;
    if (surface === "conversation") {
      return "docked";
    }
    return this.presentation === "code" && surface !== "terminal"
      ? "floating"
      : "hidden";
  }

  private readonly floatingConversationChange = (
    event: CustomEvent<FloatingConversationChangeDetail>,
  ) => {
    this.taskDetail.value?.setFloatingConversationShown(
      Boolean(event.detail?.open),
    );
  };

  // A creation handoff may precede or follow the URL for the same Task.
  // Only route entry supplies a new route and presentation.
  private bindTask(threadId: string, options?: TaskOpenOptions) {
    const previous = this.subjectKind;
    const previousRoute = this.subject.route;
    const route = options && (options.route ?? { kind: "tasks" });
    if (!this.subject.selectTask(threadId, route)) {
      this.deactivate();
      return false;
    }
    this.leavePreviousSubject(previous);
    this.terminalNavigation.followRoute(this.subject.route);
    this.presentation = options?.presentation ?? this.presentation;
    const floating = this.floatingConversation.value;
    if (
      floating?.sheet &&
      JSON.stringify(previousRoute) !== JSON.stringify(this.subject.route)
    ) {
      floating.fold();
    }
    return true;
  }

  /**
   * The terminal toggle behind the header button and Ctrl+`. The terminal
   * screen returns to where it was before, whatever its connection shows; any
   * other screen enters the terminal, taking it from wherever it is shown.
   */
  toggleTerminal() {
    this.performUpdate();
    const identity = this.subject.identity;
    if (!identity || this.hidden || !this.subject.terminalDirectory) {
      return false;
    }
    if (this.subject.requestedSurface === "terminal") {
      this.leaveTerminal();
      return true;
    }
    const from = this.subject.route;
    this.requestSubjectRoute(this.terminalNavigation.enter(identity, from));
    return true;
  }

  /** Whether `element` takes keystrokes for the terminal on screen. */
  ownsTerminalInput(element: Element | null | undefined) {
    return (
      this.subject.presentedSurface === "terminal" &&
      Boolean(this.terminalPage.value?.ownsInput(element))
    );
  }

  ownsEditingEscape(element: Element | null) {
    return (
      this.subjectKind === "section" &&
      Boolean(this.sectionDetail.value?.ownsEditingEscape(element))
    );
  }

  get headerHidden() {
    return this.hasAttribute("data-header-hidden");
  }

  protected override firstUpdated() {
    this.taskDetail.value?.setLiveUpdates(this.liveUpdates);
  }

  override render() {
    const kind = this.subjectKind;
    const surface = this.subject.presentedSurface;
    const header = this.headerSnapshot(surface);
    const subjectSurface = kind === "task" ? "conversation" : "new";
    const floating = this.conversationPresentation() === "floating";
    return html`
      <div class="common-detail-shell">
        <caffold-detail-header
          ${drawn(this.header)}
          .snapshot=${header}
          ?hidden=${!header}
          @caffold:task-detail-summary-intent=${this.summaryIntent}
          @caffold:segmented-control-intent=${this.handleViewIntent}
          @caffold:task-detail-git-intent=${this.handleGitMenuIntent}
          @caffold:task-detail-terminal-intent=${this.terminalButtonIntent}
        ></caffold-detail-header>
        <div
          class="detail-layout-body"
          ?data-floating-conversation=${floating}
        >
          <div
            class="detail-subject-slot"
            ?hidden=${surface !== subjectSurface && !floating}
          >
            <caffold-task-detail-floating-conversation
              ${drawn(this.floatingConversation)}
              @caffold:floating-conversation-change=${this.floatingConversationChange}
            >
              <caffold-task-detail
                ${drawn(this.taskDetail)}
                ?hidden=${kind !== "task" || (surface !== subjectSurface && !floating)}
                @caffold:task-subject-snapshot=${this.taskSubjectSnapshot}
                @caffold:task-detail-transport-change=${this.taskTransportChange}
              ></caffold-task-detail>
            </caffold-task-detail-floating-conversation>
            <caffold-section-detail
              ${drawn(this.sectionDetail)}
              ?hidden=${kind !== "section" || surface !== subjectSurface}
              @caffold:section-detail-intent=${this.handleSectionDetailIntent}
            ></caffold-section-detail>
          </div>
          <div
            ${drawn(this.reviewSlot)}
            class="detail-review-slot"
            ?hidden=${surface !== "review"}
            @caffold:task-review-route-intent=${this.handleReviewRouteIntent}
          ></div>
          <div
            ${drawn(this.gitSlot)}
            class="detail-git-slot"
            ?hidden=${surface !== "git"}
            @caffold:request-git-route=${this.handleGitRouteIntent}
          ></div>
          <div
            ${drawn(this.githubSlot)}
            class="detail-github-slot"
            ?hidden=${surface !== "github"}
            @caffold:request-github-route=${this.handleGithubRouteIntent}
          ></div>
          <div class="detail-terminal-slot" ?hidden=${surface !== "terminal"}>
            <caffold-terminal-page
              ${drawn(this.terminalPage)}
              @caffold:terminal-page-leave=${this.terminalLeave}
              @caffold:terminal-page-header=${this.terminalHeaderChange}
              @caffold:terminal-page-state=${this.terminalStateChange}
            ></caffold-terminal-page>
          </div>
        </div>
      </div>
    `;
  }

  // Selection changes first: a departing Task can publish synchronously as
  // its requests close. Its final snapshot belongs to the old selection.
  private leavePreviousSubject(
    previous: DetailSubject["kind"],
    options?: { retainComposerDom?: boolean },
  ) {
    if (previous === this.subjectKind) return;
    if (previous === "task") {
      this.taskDetail.value?.deactivate(options);
      this.deactivateSharedChildren();
    } else if (previous === "section") {
      this.deactivateSectionSurfaces();
      this.sectionDetail.value?.clear();
    }
  }

  private selectedTaskContextPath() {
    return this.subjectKind === "task"
      ? (this.taskDetail.value?.selectedTaskContextPath() ?? "")
      : (this.sectionDetail.value?.selectedContextPath() ?? "");
  }

  private headerSnapshot(surface: string): DetailHeaderSnapshot | null {
    const route = this.subject.route;
    const context = {
      surface,
      reviewScope: route?.reviewScope,
      baseRef: route?.baseRef,
      terminalAvailable: Boolean(this.subject.terminalDirectory),
    };
    if (this.subject.section) {
      return {
        ...context,
        kind: "section",
        section: this.subject.section,
        repositoryAvailable: this.subject.hasRepository,
      };
    }
    const canonicalTask = this.subject.canonicalTask;
    const listed = this.subject.listed;
    const task = canonicalTask ?? listed?.task;
    if (!task) {
      return null;
    }
    const snapshot = this.subject.snapshot;
    return {
      ...context,
      kind: "task",
      listedRepository: listed?.repository ?? false,
      repositoryAvailable: this.subject.hasRepository,
      summary: {
        task,
        canonicalTaskAvailable: Boolean(canonicalTask),
        archiveBlockedByActive:
          taskThreadStatusType(canonicalTask) === "active",
        transportState: (snapshot?.transportState ??
          this.streamState ??
          "idle") as TaskTransportState,
        contextPath: snapshot?.contextPath ?? this.selectedTaskContextPath(),
        provider: snapshot?.provider,
        archiveState: snapshot?.archiveState,
        pinned: listed?.pinned ?? null,
        pinState: snapshot?.pinState,
        worktreePrepared: Boolean(listed?.task.worktree),
        serverPaths: this.serverPaths,
      },
    };
  }

  private taskSubjectSnapshot(event: CustomEvent<TaskSubjectSnapshot>) {
    if (event.target !== this.taskDetail.value) {
      return;
    }
    event.stopPropagation();
    if (!this.subject.observeTask(event.detail)) return;
    this.syncTaskPresentation();
    void this.activateSharedSurface();
  }

  private syncTaskPresentation() {
    this.rebindSharedDomainContext();
    const surface = this.subject.presentedSurface;
    this.draw();
    this.syncHeaderVisibility(surface);
    this.floatingConversation.value?.setSnapshot({
      presentation: this.conversationPresentation(),
      subjectKey: this.subject.identityKey,
      unseen: Boolean(this.subject.canonicalTask?.unseen),
    });
    this.taskDetail.value?.reconcileVisibleSurface();
  }

  private syncSectionPresentation() {
    if (!this.subject.section) {
      return;
    }
    this.rebindSharedDomainContext();
    const surface = this.subject.presentedSurface;
    this.draw();
    this.floatingConversation.value?.setSnapshot({
      presentation: "hidden",
      subjectKey: "",
      unseen: false,
    });
    this.syncHeaderVisibility(surface);
    if (surface === "new") {
      this.sectionDetail.value?.activate();
    } else {
      this.sectionDetail.value?.deactivate();
    }
  }

  private activateSharedSurface() {
    const surface = this.subject.presentedSurface;
    if (surface !== "review") {
      this.reviews.deactivate();
    }
    if (surface !== "git") {
      this.gitLayout()?.deactivate();
    }
    if (surface !== "github") {
      this.githubLayout()?.deactivate();
    }
    if (surface !== "terminal") {
      this.terminalPage.value?.deactivate();
    }
    if (surface === "terminal") {
      return this.activateTerminal();
    }
    if (surface === "review" && this.subject.identity) {
      const identity = this.subject.identity;
      const review = this.reviews.show(
        this.subject.identityKey,
        this.liveUpdates,
      );
      if (!review) {
        return null;
      }
      review.setDetailContext({
        identity,
        path: this.subject.reviewRoot,
        repository: this.subject.repository,
        route: this.reviewContextRoute(),
      });
      return review;
    }
    if (surface === "git" || surface === "github") {
      return this.activateRepositorySurface(surface);
    }
    return null;
  }

  private activateRepositorySurface(surface: "git" | "github") {
    const child =
      surface === "git" ? this.ensureGitLayout() : this.ensureGithubLayout();
    const route = this.domainContextRoute();
    const repository = this.subject.repository;
    if (!repository?.rootPath) {
      child.deactivate();
      child.reset();
      child.prepareRoute(route);
      return child;
    }
    const { rootPath } = repository;
    const url = routeUrl(this.subject.route);
    // Leaving the screen or changing repository context deactivates the child.
    // Only a child still on screen can reuse its read for the same address.
    if (child.active && this.lastRepositoryRouteUrl === url) {
      return child;
    }
    this.lastRepositoryRouteUrl = url;
    return child.activate(route, {
      context: {
        path: rootPath,
        repository,
        composerSettings: this.subject.section?.composerSettings ?? null,
      },
      routeOptions: {
        resolvePath: (path: string) => joinLogicalPath(rootPath, path),
      },
    });
  }

  // The terminal screen may give the header's height to the terminal. Tasks
  // hears of each change, because the corner controls stand on this header.
  private syncHeaderVisibility(surface: string) {
    const hidden =
      surface === "terminal" && Boolean(this.terminalPage.value?.headerHidden);
    if (hidden === this.headerHidden) {
      return;
    }
    this.toggleAttribute("data-header-hidden", hidden);
    this.dispatchEvent(
      new CustomEvent("caffold:detail-header-change", { bubbles: true }),
    );
  }

  private rebindSharedDomainContext() {
    const identity = this.subject.identity;
    const key = JSON.stringify([
      identity?.kind,
      identity?.id,
      this.subject.repositoryRoot,
      this.subject.hasRepository,
    ]);
    if (key === this.sharedDomainContextKey) {
      return false;
    }
    this.gitLayout()?.deactivate();
    this.githubLayout()?.deactivate();
    this.gitLayout()?.reset();
    this.githubLayout()?.reset();
    this.header.value?.closeRepositoryMenu();
    this.sharedDomainContextKey = key;
    return true;
  }

  private reviewContextRoute(): ParsedRoute | null {
    const section = this.subject.section;
    return section
      ? {
          kind: "tasks",
          threadId: `section:${section.id}`,
          review: true,
          ...reviewFields(this.subject.route),
        }
      : this.subject.route;
  }

  private domainContextRoute(): ParsedRoute {
    const section = this.subject.section;
    return section
      ? {
          kind: routeMode(this.subject.route) ?? "tasks",
          threadId: `section:${section.id}`,
          ...domainFields(this.subject.route),
        }
      : (this.subject.route ?? { kind: "tasks" });
  }

  private deactivateSectionSurfaces() {
    this.sectionDetail.value?.deactivate();
    this.deactivateSharedChildren();
  }

  private deactivateSharedChildren() {
    this.header.value?.deactivate();
    this.terminalPage.value?.deactivate();
    this.reviews.deactivate();
    this.gitLayout()?.deactivate();
    this.githubLayout()?.deactivate();
  }

  private taskTransportChange(
    event: CustomEvent<TaskDetailTransportChangeDetail>,
  ) {
    if (event.target !== this.taskDetail.value) {
      return;
    }
    event.stopPropagation();
    this.dispatchEvent(
      new CustomEvent<TaskDetailTransportChangeDetail>(
        TASK_DETAIL_TRANSPORT_CHANGE_EVENT,
        {
          bubbles: true,
          composed: true,
          detail: event.detail,
        },
      ),
    );
  }

  private summaryIntent(event: CustomEvent<TaskSummaryIntent>) {
    if (event.target !== this.header.value) {
      return;
    }
    event.stopPropagation();
    if (event.detail?.type === "archive") {
      void this.taskDetail.value?.archiveSelectedTask(
        event.detail.confirmation,
      );
    } else if (event.detail?.type === "fork-failed") {
      this.taskDetail.value?.reportTaskAbsence(
        event.detail.taskId,
        event.detail.error,
      );
    } else if (event.detail?.type === "pin" || event.detail?.type === "unpin") {
      void this.taskDetail.value?.pinSelectedTask(event.detail.type === "pin");
    }
  }

  private handleViewIntent(event: CustomEvent<SegmentedControlIntentDetail>) {
    if (event.target !== this.header.value) {
      return;
    }
    event.stopPropagation();
    const view = event.detail?.value;
    const preservedReviewRoute = this.reviews
      .forSubject(this.subject.identityKey)
      ?.currentTaskRoute();
    if (this.subjectKind === "section") {
      const sectionId = `${this.subject.section?.id ?? ""}`;
      this.requestSectionRoute(
        view === "new"
          ? { sectionId }
          : {
              sectionId,
              sectionSurface: "review",
              ...reviewFields(preservedReviewRoute ?? this.subject.route),
              reviewScope: view === "branch" ? "branch" : "working",
            },
      );
      return;
    }
    const threadId = this.subject.identity?.id;
    const worktree = this.subject.canonicalTask?.worktree;
    this.requestTaskRoute(
      view === "conversation"
        ? { kind: "tasks", threadId }
        : {
            ...(preservedReviewRoute ?? {}),
            kind: "tasks",
            threadId,
            review: true,
            reviewScope: view === "branch" ? "branch" : "working",
            reviewNavigator:
              preservedReviewRoute?.reviewNavigator ??
              (worktree ? "changes" : "files"),
            reviewViewer:
              preservedReviewRoute?.reviewViewer ??
              (worktree ? "diff" : "source"),
            path: preservedReviewRoute?.path ?? "",
            baseRef: preservedReviewRoute?.baseRef ?? "",
          },
    );
  }

  private handleGitMenuIntent(event: CustomEvent<GitMenuIntent>) {
    if (event.target !== this.header.value) {
      return;
    }
    event.stopPropagation();
    const { surface, kind } = event.detail;
    if (this.subjectKind === "section") {
      this.requestSectionRoute({
        sectionId: `${this.subject.section?.id ?? ""}`,
        sectionSurface: surface,
        sectionTool: kind,
      });
      return;
    }

    this.requestTaskRoute({ kind, threadId: this.subject.identity?.id });
  }

  private handleReviewRouteIntent(
    event: CustomEvent<TaskReviewRouteIntentDetail>,
  ) {
    if (event.target !== this.reviews.active) {
      return;
    }
    event.stopPropagation();
    if (this.subjectKind === "section") {
      this.requestSectionRoute({
        sectionId: `${this.subject.section?.id ?? ""}`,
        sectionSurface: "review",
        ...reviewFields(event.detail?.route),
      });
    } else {
      this.requestTaskRoute(event.detail?.route);
    }
  }

  private handleGitRouteIntent(event: CustomEvent<RequestGitRouteDetail>) {
    if (!this.gitLayout()?.contains(event.target as Node)) {
      return;
    }
    event.stopPropagation();
    this.requestRepositoryRoute(
      "git",
      event.detail?.route,
      event.detail?.options?.updateCurrentRoute,
    );
  }

  private handleGithubRouteIntent(
    event: CustomEvent<RequestGithubRouteDetail>,
  ) {
    if (!this.githubLayout()?.contains(event.target as Node)) {
      return;
    }
    event.stopPropagation();
    this.requestRepositoryRoute("github", event.detail?.route);
  }

  private handleSectionDetailIntent(event: CustomEvent<GitHubShortcutIntent>) {
    const kind = event.detail?.kind;
    if (
      !this.sectionDetail.value?.contains(event.target as Node) ||
      event.detail?.type !== "open-github" ||
      (kind !== "issues" && kind !== "pulls")
    ) {
      return;
    }
    event.stopPropagation();
    this.requestSectionRoute({
      sectionId: this.subject.section?.id,
      sectionSurface: "github",
      sectionTool: kind,
    });
  }

  private terminalButtonIntent(event: Event) {
    if (event.target !== this.header.value) {
      return;
    }
    event.stopPropagation();
    this.toggleTerminal();
  }

  private terminalLeave(event: Event) {
    if (event.target !== this.terminalPage.value) {
      return;
    }
    event.stopPropagation();
    this.leaveTerminal();
  }

  private terminalHeaderChange(event: Event) {
    if (event.target !== this.terminalPage.value) {
      return;
    }
    event.stopPropagation();
    this.syncHeaderVisibility(this.subject.presentedSurface);
  }

  private terminalStateChange(event: CustomEvent<TerminalPageStateDetail>) {
    if (event.target !== this.terminalPage.value) {
      return;
    }
    event.stopPropagation();
    // A lost terminal socket is recovered like a lost Task stream.
    this.dispatchEvent(
      new CustomEvent<TaskDetailTransportChangeDetail>(
        TASK_DETAIL_TRANSPORT_CHANGE_EVENT,
        {
          bubbles: true,
          composed: true,
          detail: {},
        },
      ),
    );
  }

  /** Returns from the terminal to the surface the subject showed before it. */
  private leaveTerminal() {
    const identity = this.subject.identity;
    if (!identity || this.subject.requestedSurface !== "terminal") {
      return;
    }
    this.requestSubjectRoute(this.terminalNavigation.leave(identity));
  }

  private activateTerminal() {
    const subject = this.subject.identity;
    if (!subject) return null;
    const page = this.terminalPage.value;
    page?.activate({
      subject,
      cwd: this.subject.terminalDirectory,
      mode: this.terminalNavigation.consumeActivationMode(subject),
    });
    return page;
  }

  private requestSubjectRoute(route: ParsedRoute) {
    if (this.subjectKind === "section") {
      this.requestSectionRoute(route);
    } else {
      this.requestTaskRoute(route);
    }
  }

  private requestRepositoryRoute(
    surface: "git" | "github",
    route: RepositoryRoute | undefined,
    updateCurrentRoute = false,
  ) {
    if (!route) {
      return;
    }
    const subject = this.subject.identity;
    if (!subject) return;
    // Child file paths start at Caffold's root. URL paths start at the repository.
    const relativeRoute = route.path
      ? {
          ...route,
          path: repositoryRelativePath(this.subject.repositoryRoot, route.path),
        }
      : route;
    if (subject.kind === "section") {
      this.requestSectionRoute({
        // Changing Compare refs keeps the Section's Review choices.
        ...(updateCurrentRoute ? this.subject.route : {}),
        sectionId: subject.id,
        sectionSurface: surface,
        sectionTool: route.kind,
        ...domainFields(relativeRoute),
      });
    } else {
      this.requestTaskRoute({ ...relativeRoute, threadId: subject.id });
    }
  }

  private requestTaskRoute(route: ParsedRoute | null | undefined) {
    if (!route || !this.subject.identity?.id) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<TaskDetailIntent>(TASK_DETAIL_INTENT_EVENT, {
        bubbles: true,
        composed: true,
        detail: {
          type: routeDomain(route) ? "domain-route" : "review-route",
          route,
        },
      }),
    );
  }

  private requestSectionRoute(
    route: SectionRouteRequest,
    { correction = false } = {},
  ) {
    const normalized = sectionDetailRoute(route);
    if (!normalized) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<TaskDetailIntent>(TASK_DETAIL_INTENT_EVENT, {
        bubbles: true,
        composed: true,
        detail: {
          type: routeDomain(normalized) ? "domain-route" : "review-route",
          route: normalized,
          correction,
        },
      }),
    );
  }

  private ensureGitLayout() {
    let layout = this.gitLayout();
    if (!layout) {
      layout = document.createElement("caffold-task-git-layout");
      layout.setLiveUpdates(this.liveUpdates);
      this.gitSlot.value?.replaceChildren(layout);
    }
    return layout;
  }

  private ensureGithubLayout() {
    let layout = this.githubLayout();
    if (!layout) {
      layout = document.createElement("caffold-task-github-layout");
      this.githubSlot.value?.replaceChildren(layout);
    }
    return layout;
  }

  private draw() {
    this.requestUpdate();
    this.performUpdate();
  }

  private gitLayout() {
    return this.gitSlot.value?.querySelector<CaffoldTaskGitLayout>(
      ":scope > caffold-task-git-layout",
    );
  }

  private githubLayout() {
    return this.githubSlot.value?.querySelector<CaffoldTaskGithubLayout>(
      ":scope > caffold-task-github-layout",
    );
  }
}

function reviewFields(route: Partial<ParsedRoute> | null | undefined) {
  const viewer = route?.reviewViewer;
  return {
    reviewScope: route?.reviewScope === "branch" ? "branch" : "working",
    reviewNavigator: route?.reviewNavigator === "files" ? "files" : "changes",
    reviewViewer: isReviewViewer(viewer) ? viewer : "diff",
    reviewFind: `${route?.reviewFind ?? ""}`,
    reviewFindAt: `${route?.reviewFindAt ?? ""}`,
    path: `${route?.path ?? ""}`,
    line: route?.line ?? null,
    baseRef: `${route?.baseRef ?? ""}`,
  };
}

function domainFields(route: Partial<RepositoryRoute> | null | undefined) {
  return {
    baseRef: `${route?.baseRef ?? ""}`,
    headRef: `${route?.headRef ?? ""}`,
    page: route?.page ?? 1,
    sha: `${route?.sha ?? ""}`,
    number: route?.number ?? null,
    files: Boolean(route?.files),
    path: `${route?.path ?? ""}`,
  };
}

function joinLogicalPath(root: string, path: string) {
  const base = cleanLogicalPath(root);
  const relative = cleanLogicalPath(path);
  return relative && relative !== "."
    ? cleanLogicalPath(`${base}/${relative}`)
    : base;
}

function repositoryRelativePath(rootPath: string, path: string) {
  const target = cleanLogicalPath(path);
  if (target === rootPath || path.split(/[/\\]/).includes("..")) {
    return "";
  }
  const prefix = `${rootPath}/`;
  return target.startsWith(prefix) ? target.slice(prefix.length) : target;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-detail-layout": CaffoldDetailLayout;
  }
}
