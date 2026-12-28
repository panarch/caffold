import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import type { ActionHintScope } from "#app/action-hint-scope.js";
import {
  emptyActionHintScope,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { TaskDetail } from "#app/api.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message } from "#app/localization.js";
import {
  type ParsedRoute,
  routeDomain,
  routeTarget,
  sectionDetailRoute,
} from "#app/navigation-routes.js";
import type { WorkspaceLiveUpdates } from "#app/pages/(task-workspace)/live-updates.js";
import type { TaskStoreStatusSnapshot } from "#app/pages/(task-workspace)/task-store-status.js";
import {
  emptyScrollSurfaceScope,
  mergeScrollSurfaceScopes,
} from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type { FilePlace } from "#components/file-viewer-presentation.js";
import type { ComposerSubmission } from "../../components/(conversation)/composer.js";
import {
  type TaskTransportState,
  taskWorkBlocksArchive,
} from "../../runtime-state.js";
import { sectionLabel } from "../../task-format.js";
import { taskDetailId, taskIdOf } from "../../task-identity.js";
import {
  directoryPathDisplay,
  type ServerPaths,
} from "../components/directory-path.js";
import type { ListedTask } from "../task-list-model.js";
import { copy } from "./layout.locale.js";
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
import "../../components/(conversation)/floating-conversation.js";
import type {
  CaffoldFloatingConversation,
  FloatingConversationChangeDetail,
  FloatingConversationPresentation,
} from "../../components/(conversation)/floating-conversation.js";
import type { GitMenuIntent } from "./components/git-menu.js";
import "./components/header.js";
import type {
  CaffoldDetailHeader,
  DetailHeaderSnapshot,
} from "./components/header.js";
import "../../components/browser-view.js";
import type { CaffoldBrowserView } from "../../components/browser-view.js";
import "./terminal/page.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import type { SegmentedControlIntentDetail } from "#components/segmented-control.js";
import type { RequestGitRouteDetail } from "./(git)/layout.js";
import type { RequestGithubRouteDetail } from "./(github)/layout.js";
import type { TaskReviewRouteIntentDetail } from "./(review)/layout.js";
import type { GitHubShortcutIntent } from "./(section)/components/github-shortcuts.js";
import { RepositorySurfaces } from "./layout/repository-surfaces.js";
import { ReviewCache } from "./layout/review-cache.js";
import {
  routeForChild,
  routeForView,
  routeFromRepository,
  routeFromReview,
} from "./layout/routes.js";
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

import fileHeader from "#app/pages/(task-workspace)/component-styles/file-header.css.js";
import fileListHeading from "#app/pages/(task-workspace)/component-styles/file-list-heading.css.js";
import styles from "./layout.css.js";

// Code, terminal and browser screens take the full workspace width.
export type DetailPresentation = "code" | "reading";

// What Tasks hands a Task's Detail with its route.
interface TaskOpenOptions {
  preserveLoadedTask?: boolean;
  route?: ParsedRoute | null;
  presentation?: DetailPresentation;
  linkNavigation?: symbol;
}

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
  static override styles = [
    scopedStyle(fileHeader, ".detail-review-slot"),
    scopedStyle(fileHeader, ".detail-git-slot"),
    scopedStyle(fileHeader, ".detail-github-slot"),
    scopedStyle(fileListHeading, ".detail-review-slot"),
    styles,
  ];

  private readonly subject = new DetailSubject();
  private presentation: DetailPresentation = "reading";
  private linkNavigation: symbol | undefined;
  private serverPaths: ServerPaths = {};
  private transportAvailable = true;
  private taskStoreStatusSnapshot: TaskStoreStatusSnapshot | null = null;
  private liveUpdates: WorkspaceLiveUpdates | null = null;
  private readonly terminalNavigation = new TerminalNavigation();

  private readonly header = new DrawnRef<CaffoldDetailHeader>(this);
  private readonly taskDetail = new DrawnRef<CaffoldTaskDetail>(this);
  private readonly floatingConversation =
    new DrawnRef<CaffoldFloatingConversation>(this);
  private readonly sectionDetail = new DrawnRef<CaffoldSectionDetail>(this);
  private readonly reviewSlot = new DrawnRef<HTMLDivElement>(this);
  private readonly reviews = new ReviewCache(this.reviewSlot);
  private readonly gitSlot = new DrawnRef<HTMLDivElement>(this);
  private readonly githubSlot = new DrawnRef<HTMLDivElement>(this);
  private readonly repositories = new RepositorySurfaces(
    this.gitSlot,
    this.githubSlot,
  );
  private readonly browserPage = new DrawnRef<CaffoldBrowserView>(this);
  private readonly terminalPage = new DrawnRef<CaffoldTerminalPage>(this);

  override connectedCallback() {
    super.connectedCallback();
    this.performUpdate();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
    this.reviews.clear();
    this.repositories.clear();
  }

  setLiveUpdates(liveUpdates: WorkspaceLiveUpdates | null | undefined) {
    this.performUpdate();
    this.liveUpdates = liveUpdates ?? null;
    this.taskDetail.value?.setLiveUpdates(this.liveUpdates);
    this.repositories.git?.setLiveUpdates(this.liveUpdates);
    this.reviews.setLiveUpdates(this.liveUpdates);
  }

  prepare(taskId: string, options: TaskOpenOptions = {}) {
    this.performUpdate();
    if (!this.bindTask(taskId, options)) return;
    this.taskDetail.value?.prepare(taskId, options);
  }

  async open(taskId: string, options: TaskOpenOptions = {}) {
    this.performUpdate();
    if (!this.bindTask(taskId, options)) return null;
    return this.taskDetail.value?.open(taskId, options);
  }

  adoptCreatedDetail(
    detail: TaskDetail | null | undefined,
    submission?: Partial<ComposerSubmission> | null,
  ) {
    this.performUpdate();
    const taskId = taskDetailId(detail);
    const child = this.taskDetail.value;
    if (
      !child ||
      !detail?.task ||
      !taskId.trim() ||
      taskIdOf(detail.task) !== taskId
    )
      return false;
    this.bindTask(taskId);
    return child.adoptCreatedDetail(detail, submission);
  }

  prepareSection(
    section: DetailSection | null | undefined,
    route: SectionRouteRequest | null | undefined,
    linkNavigation?: symbol,
  ) {
    this.performUpdate();
    this.reviews.active?.captureNavigatorScroll();
    const previous = this.subjectKind;
    const rebind =
      previous === "section" && !this.subject.matchesSection(section);
    if (!section || !this.subject.selectSection(section, route)) {
      this.deactivate();
      return false;
    }

    this.linkNavigation = linkNavigation;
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
    linkNavigation?: symbol,
  ) {
    if (
      !this.prepareSection(section, route, linkNavigation) ||
      !this.subject.section
    ) {
      return null;
    }

    // Outside Git a Section keeps New Task, its terminal, and Review on its
    // files; Git and GitHub return to New Task.
    const surface = this.subject.route?.sectionSurface;
    if (
      !this.subject.section.repository &&
      surface !== "new" &&
      surface !== "terminal" &&
      surface !== "review"
    ) {
      this.requestRoute(routeForView(this.subject, "new"), {
        correction: true,
      });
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
    this.repositories.github?.setContext({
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
    this.reviews.active?.captureNavigatorScroll();
    const previous = this.subjectKind;
    this.subject.release();
    this.linkNavigation = undefined;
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
        get label() {
          return message(copy.sidePanel);
        },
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
    const body = this.inputBody();
    const pull = { scopeId: `detail:${identityKey}`, clipRoots: [this] };
    const activeChildScope =
      body.kind === "terminal"
        ? body.owner?.actionHintScope(pull)
        : body.owner?.actionHintScope();
    return mergeActionHintScopes(
      { blocked: body.kind === "loadingTask" },
      this.header.value?.actionHintScope(pull),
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
    const body = this.inputBody();
    const activeChild =
      body.kind === "loadingTask" || body.kind === "terminal"
        ? []
        : (body.owner?.keyboardNavigationContexts() ?? []);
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
    const body = this.inputBody();
    if (body.kind === "loadingTask" || body.kind === "terminal") {
      return emptyScrollSurfaceScope();
    }
    const scope = body.owner?.scrollSurfaceScope();
    const conversation = this.openFloatingConversation();
    return conversation
      ? mergeScrollSurfaceScopes(scope, conversation.scrollSurfaceScope())
      : (scope ?? emptyScrollSurfaceScope());
  }

  // Input scopes follow the presented body even while its routed file screen
  // is still attaching or a Task is waiting for its detail.
  private inputBody() {
    const surface = this.subject.presentedSurface;
    switch (surface) {
      case "conversation": {
        const task = this.taskDetail.value;
        const owner = task?.hidden ? null : task;
        return {
          kind: owner?.loading ? "loadingTask" : "subject",
          owner,
        } as const;
      }
      case "new": {
        const section = this.sectionDetail.value;
        return {
          kind: "subject",
          owner: section?.hidden ? null : section,
        } as const;
      }
      case "browser":
        return { kind: "browser", owner: this.browserPage.value } as const;
      case "terminal":
        return { kind: "terminal", owner: this.terminalPage.value } as const;
      default:
        return {
          kind: "file",
          owner: this.fileSurfaceLayout(surface),
        } as const;
    }
  }

  private fileSurfaceLayout(surface: string) {
    switch (surface) {
      case "review":
        return this.reviews.active;
      case "git":
      case "github":
        return this.repositories[surface];
      default:
        return null;
    }
  }

  // The card's controls accompany the underlying screen. Its conversation
  // contributes actions only while open.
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

  // File screens and Browser view share the same floating conversation.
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
  private bindTask(taskId: string, options?: TaskOpenOptions) {
    if (options) this.reviews.active?.captureNavigatorScroll();
    const previous = this.subjectKind;
    const previousRoute = this.subject.route;
    const route = options && (options.route ?? { kind: "tasks" });
    if (!this.subject.selectTask(taskId, route)) {
      this.deactivate();
      return false;
    }

    if (options) this.linkNavigation = options.linkNavigation;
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
    this.requestTerminalRoute(this.terminalNavigation.enter(identity, from));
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

  // Whether Integrated Review or Git shows an open file, whose heading takes
  // the top of a phone in place of this header.
  get fileOpen() {
    return this.hasAttribute("data-file-open");
  }

  get taskAbsent() {
    return this.hasAttribute("data-task-absent");
  }

  protected override firstUpdated() {
    this.taskDetail.value?.setLiveUpdates(this.liveUpdates);
  }

  private browserAccepted(
    event: HTMLElementEventMap["caffold:browser-request-accepted"],
  ) {
    const { taskId, requestId } = event.detail;
    if (
      this.subject.browserRoute?.taskId !== taskId ||
      this.subject.browserRoute.request !== requestId
    )
      return;
    this.dispatchEvent(
      new CustomEvent("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: {
          route: { kind: "tasks", taskId, browser: true },
          correction: true,
        },
      }),
    );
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
            <caffold-floating-conversation
              ${drawn(this.floatingConversation)}
              @caffold:floating-conversation-change=${this.floatingConversationChange}
            >
              <caffold-task-detail
                ${drawn(this.taskDetail)}
                ?hidden=${kind !== "task" || (surface !== subjectSurface && !floating)}
                @caffold:task-subject-snapshot=${this.taskSubjectSnapshot}
                @caffold:task-detail-transport-change=${this.taskTransportChange}
              ></caffold-task-detail>
            </caffold-floating-conversation>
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
          ${
            surface === "browser" && this.subject.browserRoute
              ? html`
                  <caffold-browser-view
                    ${drawn(this.browserPage)}
                    .session=${this.subject.browserRoute}
                    @caffold:browser-request-accepted=${this.browserAccepted}
                  ></caffold-browser-view>
                `
              : nothing
          }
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
      reviewAvailable: this.subject.reviewAvailable,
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
        browserPrepared: Boolean(canonicalTask && snapshot?.browserPrepared),
        previewCount: canonicalTask ? snapshot?.previewCount : 0,
        archiveBlockedByWork: taskWorkBlocksArchive(canonicalTask),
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
    this.syncRepositoryContext();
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
    this.syncRepositoryContext();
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
    if (surface !== "terminal") {
      this.terminalPage.value?.deactivate();
    }

    // Where the files Review, Git, and GitHub show sit, named as Task details
    // names where the Task works, and how their paths read on this server.
    const repository = this.subject.repository;
    const rootPath = repository?.rootPath || this.subject.reviewRoot;
    const place: FilePlace = {
      rootPath,
      rootName: sectionLabel(repository?.repositoryRootPath || rootPath),
      showPath: (path) => directoryPathDisplay(path, this.serverPaths),
    };

    if (surface === "git" || surface === "github") {
      return this.repositories.activate(
        surface,
        this.subject,
        this.liveUpdates,
        place,
      );
    }

    this.repositories.deactivate();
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
        repository,
        route: routeForChild(this.subject),
        linkNavigation: this.linkNavigation,
        place,
      });
      return review;
    }
    return null;
  }

  // Browser view has its own header. The terminal can hide the shared one,
  // and on phones CSS gives its space to the open file's heading. The
  // workspace corner controls follow the shared header.
  private syncHeaderVisibility(surface: string) {
    const hidden =
      surface === "browser" ||
      (surface === "terminal" &&
        Boolean(this.terminalPage.value?.headerHidden));
    const target = routeTarget(this.subject.route);
    const fileOpen =
      (surface === "review" || surface === "git") &&
      (target === "review-file" || target === "file");
    const absent = Boolean(this.subject.snapshot?.absent);
    if (
      hidden === this.headerHidden &&
      fileOpen === this.fileOpen &&
      absent === this.taskAbsent
    ) {
      return;
    }
    this.toggleAttribute("data-header-hidden", hidden);
    this.toggleAttribute("data-file-open", fileOpen);
    this.toggleAttribute("data-task-absent", absent);
    this.dispatchEvent(
      new CustomEvent("caffold:detail-header-change", { bubbles: true }),
    );
  }

  private syncRepositoryContext() {
    if (this.repositories.rebind(this.subject)) {
      this.header.value?.closeRepositoryMenu();
    }
  }

  private deactivateSectionSurfaces() {
    this.sectionDetail.value?.deactivate();
    this.deactivateSharedChildren();
  }

  private deactivateSharedChildren() {
    this.header.value?.deactivate();
    this.terminalPage.value?.deactivate();
    this.reviews.deactivate();
    this.repositories.deactivate();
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
    const savedReview = this.reviews
      .forSubject(this.subject.identityKey)
      ?.currentTaskRoute();
    this.requestRoute(
      routeForView(this.subject, event.detail?.value, savedReview),
    );
  }

  private handleGitMenuIntent(event: CustomEvent<GitMenuIntent>) {
    if (event.target !== this.header.value) {
      return;
    }
    event.stopPropagation();
    const { surface, kind } = event.detail;
    this.requestRoute(routeFromRepository(this.subject, surface, { kind }));
  }

  private handleReviewRouteIntent(
    event: CustomEvent<TaskReviewRouteIntentDetail>,
  ) {
    if (event.target !== this.reviews.active) {
      return;
    }
    event.stopPropagation();
    this.requestRoute(routeFromReview(this.subject, event.detail?.route));
  }

  private handleGitRouteIntent(event: CustomEvent<RequestGitRouteDetail>) {
    if (!this.repositories.git?.contains(event.target as Node)) {
      return;
    }
    event.stopPropagation();
    this.requestRoute(
      routeFromRepository(
        this.subject,
        "git",
        event.detail?.route,
        event.detail?.options?.updateCurrentRoute,
      ),
    );
  }

  private handleGithubRouteIntent(
    event: CustomEvent<RequestGithubRouteDetail>,
  ) {
    if (!this.repositories.github?.contains(event.target as Node)) {
      return;
    }
    event.stopPropagation();
    this.requestRoute(
      routeFromRepository(this.subject, "github", event.detail?.route),
    );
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
    if (this.subject.section) {
      this.requestRoute(routeFromRepository(this.subject, "github", { kind }));
    }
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
    this.requestTerminalRoute(this.terminalNavigation.leave(identity));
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

  private requestTerminalRoute(route: ParsedRoute) {
    this.requestRoute(this.subject.section ? sectionDetailRoute(route) : route);
  }

  private requestRoute(route: ParsedRoute | null, { correction = false } = {}) {
    if (!route) return;
    this.dispatchEvent(
      new CustomEvent<TaskDetailIntent>(TASK_DETAIL_INTENT_EVENT, {
        bubbles: true,
        composed: true,
        detail: {
          type: routeDomain(route) ? "domain-route" : "review-route",
          route,
          ...(this.subject.section ? { correction } : {}),
        },
      }),
    );
  }

  private draw() {
    this.requestUpdate();
    this.performUpdate();
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-detail-layout": CaffoldDetailLayout;
  }
}
