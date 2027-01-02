import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  emptyActionHintScope,
  hasActionHintLayoutBox,
  mergeActionHintScopes,
  withActionHintOcclusionRoots,
} from "#app/action-hints.js";
import { type Health, restartClaudeRuntime } from "#app/api.js";
import { refreshHostLocale } from "#app/host-locale.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message as translate } from "#app/localization.js";
import {
  parentRoute,
  routeDomain,
  routeTab,
  routeTarget,
} from "#app/navigation-routes.js";
import {
  emptyScrollSurfaceScope,
  hasScrollLayoutBox,
  mergeScrollSurfaceScopes,
  type ScrollSurfaceScope,
} from "#app/scroll-scope.js";
import { containsAcrossShadowRoots } from "#app/shadow-roots.js";
import { DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./layout.locale.js";
import "#components/pane-resizer.js";
import type { CaffoldPaneResizer } from "#components/pane-resizer.js";
import {
  CODEX_RESET_CREDIT_REQUEST_EVENT,
  CODEX_RUNTIME_RESTART_REQUEST_EVENT,
  CODEX_RUNTIME_UPDATE_REQUEST_EVENT,
  CODEX_STATUS_REFRESH_REQUEST_EVENT,
  type CodexResetCreditRequestState,
  type CodexRuntimeRequestState,
  type CodexStatusSnapshot,
  codexResetCredits,
  codexRuntimeUpdateAvailable,
  createCodexStatusLifecycle,
  resetCreditExpiry,
} from "./codex-status.js";
import "./codex-status/components/reset-credit-dialog.js";
import type { CaffoldCodexResetCreditDialog } from "./codex-status/components/reset-credit-dialog.js";
import "./codex-status/components/runtime-restart-dialog.js";
import type { CaffoldCodexRuntimeRestartDialog } from "./codex-status/components/runtime-restart-dialog.js";
import "./codex-status/components/runtime-update-dialog.js";
import type { CaffoldCodexRuntimeUpdateDialog } from "./codex-status/components/runtime-update-dialog.js";
import { CONVERSATION_SWITCHER_OPEN_EVENT } from "./components/conversation-switcher-button.js";
import "./components/conversation-switcher-dialog.js";
import type {
  CaffoldConversationSwitcherDialog,
  ConversationSwitcherSelectDetail,
  ConversationSwitcherSnapshot,
  SwitcherTab,
} from "./components/conversation-switcher-dialog.js";
import "./components/language-server-install-dialog.js";
import type { CaffoldLanguageServerInstallDialog } from "./components/language-server-install-dialog.js";
import "./components/navigation.js";
import type { CaffoldTaskWorkspaceNavigation } from "./components/navigation.js";
import "./components/update-task-dialog.js";
import type { CaffoldUpdateTaskDialog } from "./components/update-task-dialog.js";
import {
  LIVE_CONNECTION_REPORT_EVENT,
  WorkspaceLiveUpdates,
} from "./live-updates.js";
import "./notes/components/navigator.js";
import type { CaffoldNotesNavigator } from "./notes/components/navigator.js";
import "./notes/layout.js";
import type { CaffoldNotesWorkspace } from "./notes/layout.js";
import {
  CAFFOLD_UPDATE_TASK_REQUEST_EVENT,
  type CaffoldUpdateSnapshot,
} from "./settings/about/page.js";
import { CLAUDE_RUNTIME_RESTART_REQUEST_EVENT } from "./settings/claude/page.js";
import "./settings/components/navigator.js";
import type { CaffoldSettingsNavigator } from "./settings/components/navigator.js";
import "./settings/layout.js";
import type { CaffoldSettingsWorkspace } from "./settings/layout.js";
import {
  createTaskStoreStatusLifecycle,
  TASK_STORE_RETRY_REQUEST_EVENT,
  type TaskStoreStatusSnapshot,
} from "./task-store-status.js";
import "./tasks/components/archived-delete-dialog.js";
import type { CaffoldTaskArchivedDeleteDialog } from "./tasks/components/archived-delete-dialog.js";
import "./tasks/components/navigator.js";
import type { CaffoldTaskNavigator } from "./tasks/components/navigator.js";
import "./tasks/layout.js";
import "./bots/layout.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import type { PaneResizeDetail } from "../../components/pane-resizer.js";
import type { CaffoldBotNavigator } from "./bots/components/navigator.js";
import type { CaffoldBotsPage } from "./bots/layout.js";
import "./bots/components/navigator.js";
import "./components/voice-chat.js";
import type { ParsedRoute } from "../../navigation-routes.js";
import type { RequestTasksRouteDetail } from "../layout.js";
import type { NoteBackTarget, WorkspaceTab } from "../navigation-history.js";
import type { CodexResetCreditConfirmedDetail } from "./codex-status/components/reset-credit-dialog.js";
import type { WorkspaceNavigationIntentDetail } from "./components/navigation.js";
import type { CaffoldVoiceChat } from "./components/voice-chat.js";
import type { LiveConnectionReport } from "./live-updates.js";
import type { TaskStartIntent } from "./task-create-intent-event.js";
import type { TaskArchivedDeleteConfirmedDetail } from "./tasks/components/archived-delete-dialog.js";
import type { CaffoldTasksPage } from "./tasks/layout.js";
import type { TaskNavigatorIntentDetail } from "./tasks/task-navigator-intent-event.js";

import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./layout.css.js";

export interface RequestWorkspaceTabDetail {
  tab: WorkspaceTab | undefined;
  fallbackRoute: ParsedRoute;
  detailInPlace: boolean;
}

const WORKSPACE_MASTER_DETAIL_MEDIA_QUERY = "(min-width: 900px)";
const ROUTE_CONTROL_ICON = "task-workspace-route-control-icon";

// A workspace route as this layout reads it; each tab's screen reads the
// rest.
interface WorkspaceRoute {
  kind: string;
  taskId?: string;
  botId?: string;
  sectionId?: string;
  [field: string]: unknown;
}

// What the Tasks screen opens a route with.
interface RouteOptions {
  selectedTab?: WorkspaceTab;
  noteBackTarget?: NoteBackTarget;
  preserveLoadedTask?: boolean;
  defaultCwdPath?: string;
  linkNavigation?: symbol;
}

// What a foreground return is still checking.
interface ForegroundProgress {
  validatingStatus(): void;
  validatingTransports(stages: { detail: boolean; list: boolean }): void;
}

// A pane the corner toggle shows and hides: what it is called, whether it
// sits beside the detail, and whether it can collapse now.
interface SidePane {
  label: string;
  beside: boolean;
  collapsible: boolean;
  collapsed: boolean;
  setCollapsed?(collapsed: boolean): void;
}

/**
 * The workspace: the navigation pane with each tab's list and the tab
 * buttons, the detail pane with each tab's screen, the corner controls, and
 * the dialogs the tabs share. It owns the live connection and the Codex and
 * Task store statuses every tab reads.
 *
 * The app shell routes here and reads it right after, so it draws at once.
 */
@customElement("caffold-task-workspace")
export class CaffoldTaskWorkspace extends CaffoldElement {
  static override styles = [
    scopedStyle(
      compactIconButton,
      ".task-workspace-route-controls > .task-workspace-route-control",
    ),
    styles,
  ];

  private mode: WorkspaceTab = "tasks";
  private selectedTab: WorkspaceTab = "tasks";
  private route: WorkspaceRoute = { kind: "tasks" };
  private codexRestartState: CodexRuntimeRequestState = {
    state: "idle",
    message: "",
  };
  private codexUpdateState: CodexRuntimeRequestState = {
    state: "idle",
    message: "",
  };
  private codexResetCreditState: CodexResetCreditRequestState = {
    state: "idle",
    message: "",
    retryPending: false,
  };
  private codexRuntimeAction = "idle";
  private claudeRestartState: { state: string; message: string } | null = null;
  private caffoldUpdate: CaffoldUpdateSnapshot | null = null;
  // The host's home folder as Caffold serves it, where install Tasks start,
  // or null when it serves none.
  private homePath: string | null = null;
  readonly liveUpdates = new WorkspaceLiveUpdates({
    onDisplayLocaleInvalidated: refreshHostLocale,
    onConnectionReport: (report) => {
      this.dispatchEvent(
        new CustomEvent<LiveConnectionReport>(LIVE_CONNECTION_REPORT_EVENT, {
          bubbles: true,
          composed: true,
          detail: report,
        }),
      );
    },
  });
  private readonly taskStoreStatusLifecycle = createTaskStoreStatusLifecycle({
    onSnapshotChange: (snapshot) => this.setTaskStoreStatusSnapshot(snapshot),
  });
  private taskStoreStatusSnapshot: TaskStoreStatusSnapshot =
    this.taskStoreStatusLifecycle.snapshot();
  private readonly codexStatusLifecycle = createCodexStatusLifecycle({
    onSnapshotChange: (snapshot) => this.setCodexStatusSnapshot(snapshot),
    onRestartStateChange: (state) => this.setCodexRestartState(state),
    onUpdateStateChange: (state) => this.setCodexUpdateState(state),
    onResetCreditStateChange: (state) => this.setCodexResetCreditState(state),
    onRuntimeActionChange: (action) => this.setCodexRuntimeAction(action),
  });
  codexStatusSnapshotValue: CodexStatusSnapshot =
    this.codexStatusLifecycle.snapshot();
  // What each tab's screen shows, as it last said.
  private presentation = {
    tasksView: "home",
    taskListState: "loading",
    taskDetailView: "conversation",
    taskDetailPresentation: "reading",
    taskDetailHeaderHidden: false,
    taskDetailFileOpen: false,
    botBrowserOpen: false,
    notesView: "list",
    notesPicker: "",
    settingsView: "list",
  };
  private taskStoreTakeover = false;
  private showBack = false;
  // A commit's Back goes to its Log; every other screen the corner Back shows
  // on sits under the Task list.
  private backToLog = false;
  private readonly hints = new ActionHints(this, {
    clipRoots: () => [this],
  });
  // Each part the workspace draws, by the name its getter reads it with.
  private readonly parts = new DrawnRefs<Element>(this);
  private detailOpen = false;
  private switchedConversationToFocus = "";
  // Which of Bots and Tasks was on screen last, for the switcher to start on.
  private lastConversationTab: SwitcherTab = "bots";
  private navigationPaneCollapsed = false;
  private sidePaneToggleState = {
    shown: false,
    enabled: true,
    expanded: true,
    label: "",
    side: "",
  };
  private readonly sidePaneResizeObserver = new ResizeObserver(() => {
    this.syncSidePaneToggle();
  });

  // CSS cannot see a keyboard on screen: iOS keeps the page laid out at full
  // height and shortens `innerHeight`. `visualViewport.height` is wrong once an
  // iPhone Duo has been folded. The bar a hardware keyboard leaves at the
  // bottom is far shorter than a quarter.
  private readonly syncKeyboard = () => {
    this.toggleAttribute(
      "data-keyboard-open",
      window.innerHeight < document.documentElement.clientHeight * 0.75,
    );
  };

  constructor() {
    super();
    this.addEventListener("caffold:side-pane-change", (event) => {
      event.stopPropagation();
      this.syncSidePaneToggle();
    });

    this.addEventListener(CAFFOLD_UPDATE_TASK_REQUEST_EVENT, (event) => {
      event.stopPropagation();
      const status = this.caffoldUpdate?.status ?? null;
      this.updateTaskDialog.open({
        status,
        composerSettings:
          this.taskNavigator.sectionForDirectory(status?.updateTask?.cwd ?? "")
            ?.composerSettings ?? null,
        opener: event.detail?.opener,
      });
    });

    this.addEventListener(CONVERSATION_SWITCHER_OPEN_EVENT, (event) => {
      event.stopPropagation();
      this.openConversationSwitcher();
    });

    this.addEventListener("caffold:language-server-install-intent", (event) => {
      event.stopPropagation();
      const { servers, opener } = event.detail;
      const path = this.homePath;
      this.languageServerInstallDialog.open({
        servers,
        path,
        composerSettings:
          path === null
            ? null
            : (this.taskNavigator.sectionForDirectory(path)?.composerSettings ??
              null),
        opener,
      });
    });

    this.addEventListener(CODEX_STATUS_REFRESH_REQUEST_EVENT, (event) => {
      event.stopPropagation();
      void this.codexStatusLifecycle.refresh().catch(() => {});
    });

    this.addEventListener(TASK_STORE_RETRY_REQUEST_EVENT, (event) => {
      event.stopPropagation();
      this.taskStoreStatusLifecycle.retry();
    });

    this.addEventListener(CODEX_RUNTIME_RESTART_REQUEST_EVENT, (event) => {
      event.stopPropagation();
      if (this.codexStatusLifecycle.canRestartRuntime()) {
        this.codexRuntimeRestartDialog.open();
      }
    });

    this.addEventListener(CODEX_RUNTIME_UPDATE_REQUEST_EVENT, (event) => {
      event.stopPropagation();
      if (this.codexStatusLifecycle.canUpdateRuntime()) {
        this.codexRuntimeUpdateDialog.open();
      }
    });

    this.addEventListener(CODEX_RESET_CREDIT_REQUEST_EVENT, (event) => {
      event.stopPropagation();
      const request = event.detail;
      const creditId = request?.creditId ?? null;
      if (!this.codexStatusLifecycle.canConsumeResetCredit(creditId)) {
        return;
      }
      const credit = codexResetCredits(
        this.codexStatusLifecycle.statusSnapshot(),
      )?.credits?.find((row) => row.id === creditId);
      this.codexResetCreditDialog.open({
        creditId,
        title: credit?.title,
        expiry: resetCreditExpiry(credit?.expiresAt)?.label,
        retry: request?.retry === true,
      });
    });

    this.addEventListener("caffold:dictation-start", (event) => {
      this.voiceChat.duringDictation(event.detail);
    });

    this.addEventListener(CLAUDE_RUNTIME_RESTART_REQUEST_EVENT, (event) => {
      event.stopPropagation();
      void this.restartClaudeRunner(event);
    });
  }

  override connectedCallback() {
    super.connectedCallback();
    this.performUpdate();
    this.sidePaneResizeObserver.observe(this);
    window.visualViewport?.addEventListener("resize", this.syncKeyboard);
    this.liveUpdates.connect();
    this.voiceChat.connect(this.liveUpdates);
    this.addEventListener("caffold:voice-request", this.voiceChat.intent);
    this.taskStoreStatusLifecycle.connect();
    this.codexStatusLifecycle.connect();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.sidePaneResizeObserver.disconnect();
    window.visualViewport?.removeEventListener("resize", this.syncKeyboard);
    this.removeEventListener("caffold:voice-request", this.voiceChat.intent);
    this.liveUpdates.disconnect();
    this.taskStoreStatusLifecycle.disconnect();
    this.codexStatusLifecycle.disconnect();
  }

  private get voiceChat() {
    return this.child<CaffoldVoiceChat>("voice-chat");
  }

  get botsPage() {
    return this.child<CaffoldBotsPage>("bots-page");
  }

  private get botNavigator() {
    return this.child<CaffoldBotNavigator>("bot-navigator");
  }

  get tasksPage() {
    return this.child<CaffoldTasksPage>("tasks-page");
  }

  get taskNavigator() {
    return this.child<CaffoldTaskNavigator>("task-navigator");
  }

  get codexRuntimeRestartDialog() {
    return this.child<CaffoldCodexRuntimeRestartDialog>(
      "codex-runtime-restart-dialog",
    );
  }

  prepareRoute(route: WorkspaceRoute, options: RouteOptions = {}) {
    this.performUpdate();
    const previousMode = this.mode;
    this.route = route;
    this.mode = routeTab(route);
    this.selectedTab = options.selectedTab ?? this.mode;
    if (this.mode === "bots" || this.mode === "tasks") {
      this.lastConversationTab = this.mode;
    }

    if (previousMode === "tasks" && this.mode !== "tasks")
      this.tasksPage.deactivate();
    if (previousMode === "bots" && this.mode !== "bots")
      this.botsPage.deactivate();
    if (previousMode === "notes" && this.mode !== "notes") {
      this.notesWorkspace.deactivate();
    }
    if (previousMode === "settings" && this.mode !== "settings") {
      this.settingsWorkspace.deactivate();
    }

    if (this.mode === "bots")
      this.botsPage.prepareRoute(route, options.linkNavigation);
    else if (this.mode === "tasks") {
      this.tasksPage.prepareRoute(route, options);
    } else if (this.mode === "notes") {
      this.notesWorkspace.prepareRoute(
        route,
        options.noteBackTarget,
        options.linkNavigation,
      );
    } else {
      this.settingsWorkspace.prepareRoute(route);
    }

    this.updateChrome();
    if (this.switchedConversationToFocus) {
      const id = this.switchedConversationToFocus;
      this.switchedConversationToFocus = "";
      this.focusOpenedConversation(id);
    }
  }

  async openRoute(route: WorkspaceRoute, options: RouteOptions = {}) {
    this.prepareRoute(route, options);
    if (this.mode === "settings") {
      return null;
    }
    if (this.mode === "notes") {
      this.notesWorkspace.activate();
      return null;
    }
    if (this.mode === "bots") {
      this.botsPage.openRoute(route);
      return null;
    }
    void this.taskNavigator.activate();
    const result = await this.tasksPage.openRoute(route, options);
    this.updateChrome();
    return result;
  }

  suspendForeground() {
    this.liveUpdates.suspend();
    this.taskStoreStatusLifecycle.suspend();
    this.codexStatusLifecycle.suspend();
    this.tasksPage.suspendForeground();
    this.botsPage.suspendForeground();
    this.settingsWorkspace.suspendForeground();
  }

  async recoverForeground({
    initialActivation = false,
    isCurrent = () => true,
    isCurrentRoute = () => true,
    progress,
  }: {
    initialActivation?: boolean;
    isCurrent?: () => boolean;
    isCurrentRoute?: () => boolean;
    progress?: ForegroundProgress;
  } = {}) {
    this.taskStoreStatusLifecycle.resume();
    this.codexStatusLifecycle.resume();
    progress?.validatingStatus();

    let storeError: unknown = null;
    // Connecting already asked the store, so the initial activation reuses an
    // answer it has instead of asking again.
    if (
      !(initialActivation && this.taskStoreStatusLifecycle.snapshot().readiness)
    ) {
      try {
        await this.taskStoreStatusLifecycle.check();
      } catch (error) {
        storeError = error;
      }
    }
    if (!isCurrent()) {
      return { stale: true, retry: false };
    }

    if (!storeError) {
      this.settingsWorkspace.resumeForeground();
    }
    if (this.mode === "notes" && !initialActivation && isCurrentRoute()) {
      this.notesWorkspace.reload();
    }

    // Hiding suspends the shared list in every mode. Navigation can replace
    // the detail while the store check is pending; its new route opens it.
    const tasksRecovery = this.tasksPage.recoverForeground({
      initialActivation,
      isCurrent,
      isDetailCurrent: () => this.mode === "tasks" && isCurrentRoute(),
      progress,
    });
    this.liveUpdates.resume();
    this.liveUpdates.retry();
    const tasks = await tasksRecovery;

    if (!initialActivation && this.mode === "bots" && isCurrentRoute()) {
      try {
        await this.botsPage.recoverForeground();
      } catch (error) {
        return { retry: true, error };
      }
    }

    if (!isCurrent()) {
      return { stale: true, retry: false };
    }
    return {
      retry: Boolean(
        storeError ||
          (!initialActivation && this.tasksPage.taskStoreOperationsBlocked()) ||
          tasks.retry,
      ),
      error: storeError ?? tasks.error ?? null,
    };
  }

  setCodexStatusSnapshot(snapshot: CodexStatusSnapshot | null | undefined) {
    this.performUpdate();
    const nextSnapshot = snapshot ?? this.codexStatusLifecycle.snapshot();
    const nextStatus = nextSnapshot.status;
    this.codexStatusSnapshotValue = nextSnapshot;
    this.settingsWorkspace.setCodexStatusSnapshot(nextSnapshot);

    if (
      nextStatus?.readiness &&
      nextStatus.readiness.state !== "restartRequired"
    ) {
      this.codexRuntimeRestartDialog.close();
    }
    if (nextStatus?.readiness && !codexRuntimeUpdateAvailable(nextStatus)) {
      this.codexRuntimeUpdateDialog.close();
    }
  }

  setTaskStoreStatusSnapshot(
    snapshot: TaskStoreStatusSnapshot | null | undefined,
  ) {
    this.performUpdate();
    this.taskStoreStatusSnapshot =
      snapshot ?? this.taskStoreStatusLifecycle.snapshot();
    this.botsPage.setStore(this.taskStoreStatusSnapshot);
    this.tasksPage.setTaskStoreStatusSnapshot(this.taskStoreStatusSnapshot);
    this.taskStoreTakeover = this.tasksPage.taskStoreRecoveryVisible();
    this.syncNavigationPane();
  }

  setBuildStatus(health: Health | null | undefined) {
    this.performUpdate();
    this.settingsWorkspace.setBuildStatus(health);
  }

  setUpdateStatus(
    status: { preparedUpdate?: { ready?: boolean } | null } | null | undefined,
  ) {
    this.performUpdate();
    this.navigation.setUpdateStatus(status);
    this.settingsWorkspace.setUpdateStatus(status);
  }

  /** Whether a newer Caffold exists, and how the last update ended. */
  setCaffoldUpdate(snapshot: CaffoldUpdateSnapshot | null | undefined) {
    this.performUpdate();
    this.caffoldUpdate = snapshot ?? null;
    this.navigation.setCaffoldUpdate(snapshot);
    this.settingsWorkspace.setCaffoldUpdate(snapshot);
  }

  setServerPaths(server: { root?: string; homePath?: string | null }) {
    this.performUpdate();
    this.homePath = server.homePath ?? null;
    this.tasksPage.setServerPaths(server);
  }

  actionHintScope() {
    const own = this.hints.scope({ scopeId: "workspace" });
    if (this.hidden) {
      return emptyActionHintScope();
    }

    const navigationClipRoots = [this, this.masterPane];
    const detailClipRoots = [this, this.detailPane];
    const navigator = this.mode === "bots" ? this.botNavigator : null;
    const modeScope =
      this.mode === "tasks" || this.mode === "bots"
        ? mergeActionHintScopes(
            (this.mode === "bots"
              ? this.botsPage
              : this.tasksPage
            ).actionHintScope(),
            navigator && hasActionHintLayoutBox(navigator)
              ? navigator.actionHintScope({
                  scopeId: "bots",
                  clipRoots: navigationClipRoots,
                })
              : null,
          )
        : this.mode === "notes"
          ? this.notesWorkspace.actionHintScope({
              scopeId: "notes",
              leftClipRoots: navigationClipRoots,
              rightClipRoots: detailClipRoots,
            })
          : mergeActionHintScopes(
              hasActionHintLayoutBox(this.settingsNavigator)
                ? this.settingsNavigator.actionHintScope({
                    scopeId: "settings",
                    clipRoots: navigationClipRoots,
                  })
                : null,
              hasActionHintLayoutBox(this.settingsWorkspace)
                ? this.settingsWorkspace.actionHintScope({
                    scopeId: "settings",
                    clipRoots: detailClipRoots,
                  })
                : null,
            );

    const resizer = this.masterResizer;
    const resizerScope = hasActionHintLayoutBox(resizer)
      ? resizer.actionHintScope({
          scopeId: "workspace:navigation-pane",
          actionId: ACTION_HINT_ACTION.CONTROL_SEPARATOR_FOCUS,
          clipRoots: [this, this.masterDetail],
        })
      : null;

    return mergeActionHintScopes(
      own,
      hasActionHintLayoutBox(this.navigation)
        ? this.navigation.actionHintScope({
            scopeId: "workspace",
            clipRoots: [this],
          })
        : null,
      this.voiceChat.actionHintScope(),
      resizerScope,
      withActionHintOcclusionRoots(modeScope, [
        this.navigation,
        this.navigationFade,
      ]),
    );
  }

  keyboardNavigationContexts() {
    const childContexts = this.hidden
      ? []
      : this.mode === "tasks" || this.mode === "bots"
        ? (this.mode === "bots"
            ? this.botsPage
            : this.tasksPage
          ).keyboardNavigationContexts()
        : this.mode === "notes"
          ? this.notesWorkspace.keyboardNavigationContexts()
          : this.settingsWorkspace.keyboardNavigationContexts();
    return mergeKeyboardNavigationContexts(
      this.voiceChat.keyboardNavigationContexts(),
      this.codexRuntimeRestartDialog.keyboardNavigationContexts(),
      this.codexRuntimeUpdateDialog.keyboardNavigationContexts(),
      this.codexResetCreditDialog.keyboardNavigationContexts(),
      this.updateTaskDialog.keyboardNavigationContexts(),
      this.languageServerInstallDialog.keyboardNavigationContexts(),
      this.archivedDeleteDialog.keyboardNavigationContexts(),
      this.conversationSwitcherDialog.keyboardNavigationContexts(),
      childContexts,
    );
  }

  scrollSurfaceScope(): ScrollSurfaceScope {
    if (this.hidden) {
      return emptyScrollSurfaceScope();
    }
    if (this.mode === "tasks" || this.mode === "bots") {
      const navigator = this.mode === "bots" ? this.botNavigator : null;
      return mergeScrollSurfaceScopes(
        (this.mode === "bots"
          ? this.botsPage
          : this.tasksPage
        ).scrollSurfaceScope(),
        navigator && hasScrollLayoutBox(navigator)
          ? navigator.scrollSurfaceScope({
              scopeId: "bots",
              clipRoots: [this.masterPane, this.workspaceSurface],
            })
          : null,
      );
    }
    const surface = this.workspaceSurface;
    if (this.mode === "notes") {
      return this.notesWorkspace.scrollSurfaceScope({
        scopeId: "notes",
        leftClipRoots: [this.masterPane, surface],
        rightClipRoots: [this.detailPane, surface],
      });
    }
    return mergeScrollSurfaceScopes(
      hasScrollLayoutBox(this.settingsNavigator)
        ? this.settingsNavigator.scrollSurfaceScope({
            scopeId: "settings",
            clipRoots: [this.masterPane, surface],
          })
        : null,
      hasScrollLayoutBox(this.settingsWorkspace)
        ? this.settingsWorkspace.scrollSurfaceScope({
            scopeId: "settings",
            clipRoots: [this.detailPane, surface],
          })
        : null,
    );
  }

  actionHintEditingEscapeTarget(editable: Element | null) {
    // The terminal and the directory and workspace editors handle Escape locally.
    if (
      this.tasksPage.ownsTerminalInput(editable) ||
      this.tasksPage.ownsEditingEscape(editable) ||
      this.botsPage.ownsEditingEscape(editable)
    ) {
      return null;
    }
    if (
      this.mode === "bots" &&
      containsAcrossShadowRoots(this.botsPage, editable)
    ) {
      return (
        this.botsPage.editingEscapeTarget(editable) ?? this.workspaceSurface
      );
    }
    if (containsAcrossShadowRoots(this.tasksPage, editable)) {
      return this.tasksPage.editingEscapeTarget(editable);
    }
    if (containsAcrossShadowRoots(this.settingsWorkspace, editable)) {
      return this.settingsWorkspace.editingEscapeTarget();
    }
    return this.workspaceSurface;
  }

  /** The terminal toggle of the open Task or Section; Tasks alone has one. */
  toggleTerminal() {
    this.performUpdate();
    return (
      !this.hidden && this.mode === "tasks" && this.tasksPage.toggleTerminal()
    );
  }

  /**
   * Open the conversation switcher over whichever screen is shown.
   *
   * Each list is otherwise read when its own tab first opens, so the switcher
   * asks for both.
   */
  openConversationSwitcher() {
    this.performUpdate();
    if (this.hidden) {
      return false;
    }
    void this.taskNavigator.activate();
    this.botNavigator.activate(this.liveUpdates);
    return this.conversationSwitcherDialog.open(
      this.switcherSnapshot(),
      this.lastConversationTab,
    );
  }

  afterActionHintActivation(target: {
    id: string;
    actionId: string;
    control?: Element | null;
  }) {
    if (
      target.actionId !== ACTION_HINT_ACTION.TASK_OPEN &&
      target.actionId !== ACTION_HINT_ACTION.TASK_OPEN_RECOVERY
    ) {
      return;
    }
    const taskId = target.id.startsWith("task:")
      ? target.id.slice("task:".length)
      : "";
    this.focusOpenedConversation(taskId, target.control as HTMLElement | null);
  }

  /**
   * The side pane toggle behind its key combinations. It does what the corner
   * button does, only while that button is shown and enabled, and reports
   * whether it acted so an unused key stays with the page.
   */
  toggleSidePaneFromKeyboard() {
    this.performUpdate();
    const pane = this.currentSidePane();
    if (
      this.hidden ||
      !pane ||
      !this.sidePaneToggleShown(pane) ||
      !pane.collapsible
    ) {
      return false;
    }
    this.toggleSidePane();
    return true;
  }

  // Each tab's screen is handed what it shares with the others once it
  // exists.
  protected override firstUpdated() {
    this.botsPage.connect(this.botNavigator, this.liveUpdates);
    this.taskNavigator.setLiveUpdates(this.liveUpdates);
    this.tasksPage.setLiveUpdates(this.liveUpdates);
    this.tasksPage.connectTaskNavigator(this.taskNavigator);
    this.notesWorkspace.connectNotesNavigator(this.notesNavigator);
    this.notesWorkspace.connectPrimarySlot(
      this.child<HTMLDivElement>("notes-primary-slot"),
    );
    this.settingsWorkspace.connectSettingsNavigator(this.settingsNavigator);

    this.setTaskStoreStatusSnapshot(this.taskStoreStatusSnapshot);
    this.setCodexStatusSnapshot(this.codexStatusSnapshotValue);
    const settings = this.settingsWorkspace;
    settings.setCodexRestartState(this.codexRestartState);
    settings.setCodexUpdateState(this.codexUpdateState);
    settings.setCodexResetCreditState(this.codexResetCreditState);
    settings.setCodexRuntimeAction(this.codexRuntimeAction);
    settings.setClaudeRestartState(this.claudeRestartState);

    this.applyNavigationPaneWidth();
    this.updateChrome();
  }

  protected override updated() {
    const presentation = this.presentation;
    const values: Record<string, string> = {
      workspaceMode: this.mode,
      tasksView: presentation.tasksView,
      taskListState: presentation.taskListState,
      taskDetailView: presentation.taskDetailView,
      taskDetailPresentation: presentation.taskDetailPresentation,
      notesView: presentation.notesView,
      notesPicker: presentation.notesPicker,
      settingsView: presentation.settingsView,
    };
    for (const [name, value] of Object.entries(values)) {
      if (this.dataset[name] !== value) {
        this.dataset[name] = value;
      }
    }

    const side = this.sidePaneToggleState.side;
    if (!side) {
      delete this.dataset.sidePaneToggle;
    } else if (this.dataset.sidePaneToggle !== side) {
      this.dataset.sidePaneToggle = side;
    }

    const flags: Record<string, boolean> = {
      "data-workspace-route-control-visible": this.showBack,
      "data-workspace-detail-full-width":
        presentation.botBrowserOpen ||
        (this.mode === "bots" && this.botsPage.boardOpen) ||
        (presentation.tasksView === "detail" && this.showsCodeSurface()),
      "data-workspace-detail-header-hidden":
        presentation.botBrowserOpen ||
        (this.mode === "tasks" && presentation.taskDetailHeaderHidden),
      "data-task-detail-file-open": presentation.taskDetailFileOpen,
      "data-task-store-takeover": this.taskStoreTakeover,
      "data-workspace-detail-open": this.detailOpen,
      "data-side-pane-collapsed": this.navigationPaneCollapsed,
    };
    for (const [name, on] of Object.entries(flags)) {
      if (this.hasAttribute(name) !== on) {
        this.toggleAttribute(name, on);
      }
    }
  }

  override render() {
    const toggle = this.sidePaneToggleState;
    const mode = this.mode;
    const backLabel = translate(
      mode === "bots"
        ? copy.back
        : this.backToLog
          ? copy.backLog
          : copy.backTasks,
    );
    return html`
      <caffold-voice-chat
        ${drawn(this.parts.of("voice-chat"))}
        @caffold:history-changed=${() => this.botsPage.historyChanged()}
      ></caffold-voice-chat>
      <div
        ${drawn(this.parts.of("route-controls"))}
        class="task-workspace-route-controls"
      >
        <button
          ${this.hints.button({
            id: "side-pane:toggle",
            label: toggle.label || translate(copy.toggleSidePane),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            owner: () => this.parts.get("route-controls"),
          })}
          type="button"
          class="task-workspace-route-control task-workspace-side-pane-toggle"
          aria-expanded=${toggle.expanded ? "true" : "false"}
          aria-label=${toggle.label || nothing}
          title=${toggle.label || nothing}
          ?disabled=${!toggle.enabled}
          ?hidden=${!toggle.shown}
          @click=${this.toggleSidePane}
        >${
          toggle.label
            ? inlineIcon("PanelLeft", toggle.label, ROUTE_CONTROL_ICON)
            : nothing
        }</button>
        <button
          ${this.hints.button({
            id: this.backToLog ? "parent:log" : "parent:tasks",
            label: backLabel,
            action: ACTION_HINT_ACTION.PARENT,
            owner: () => this.parts.get("route-controls"),
          })}
          type="button"
          class="task-workspace-route-control task-workspace-back"
          aria-label=${backLabel}
          title=${backLabel}
          ?hidden=${!this.showBack}
          @click=${this.requestParent}
        >${inlineIcon("ArrowLeft", backLabel, ROUTE_CONTROL_ICON)}</button>
        <button
          ${this.hints.button({
            id: "conversation-switcher:open",
            label: translate(copy.switchConversation),
            action: ACTION_HINT_ACTION.CONVERSATION_SWITCHER_OPEN,
            owner: () => this.parts.get("route-controls"),
          })}
          type="button"
          class="task-workspace-route-control task-workspace-switcher"
          aria-label=${translate(copy.switchConversation)}
          title=${translate(copy.switchConversation)}
          ?hidden=${!this.showBack}
          @click=${this.openConversationSwitcher}
        >${inlineIcon("History", translate(copy.switchConversation), ROUTE_CONTROL_ICON)}</button>
      </div>
      <section
        ${drawn(this.parts.of("surface"))}
        class="task-workspace-surface"
        aria-label=${translate(copy.taskWorkspace)}
        tabindex="-1"
      >
        <div
          ${drawn(this.parts.of("master-detail"))}
          class="task-workspace-master-detail"
        >
          <aside
            ${drawn(this.parts.of("master-pane"))}
            class="task-workspace-master-pane"
            aria-label=${translate(copy.workspaceNavigation)}
          >
            <caffold-task-navigator
              ${drawn(this.parts.of("task-navigator"))}
              class="tasks-list-region"
              ?hidden=${mode !== "tasks"}
              @caffold:task-navigator-intent=${this.taskNavigatorIntent}
              @caffold:active-task-list-state=${this.updateSwitcher}
            ></caffold-task-navigator>
            <caffold-bot-navigator
              ${drawn(this.parts.of("bot-navigator"))}
              ?hidden=${mode !== "bots"}
              @caffold:bot-list-change=${this.botListChange}
              @caffold:bot-list-error=${this.updateSwitcher}
              .route=${mode === "bots" ? this.route : null}
            ></caffold-bot-navigator>
            <caffold-notes-navigator
              ${drawn(this.parts.of("notes-navigator"))}
              ?hidden=${mode !== "notes"}
            ></caffold-notes-navigator>
            <caffold-settings-navigator
              ${drawn(this.parts.of("settings-navigator"))}
              ?hidden=${mode !== "settings"}
            ></caffold-settings-navigator>
            <div
              ${drawn(this.parts.of("notes-primary-slot"))}
              class="notes-primary-slot"
            ></div>
          </aside>
          <caffold-pane-resizer
            ${drawn(this.parts.of("master-resizer"))}
            start-default="380"
            start-min="280"
            start-max-ratio="0.5"
            end-min="520"
            storage-key="caffold:pane-width:task-workspace"
            collapsed-storage-key="caffold:pane-collapsed:task-workspace"
            aria-label=${translate(copy.resizeNavigationPane)}
            @caffold:pane-resize=${this.resizeNavigationPane}
          ></caffold-pane-resizer>
          <div
            ${drawn(this.parts.of("detail-pane"))}
            class="task-workspace-detail-pane"
          >
            <caffold-tasks-page
              ${drawn(this.parts.of("tasks-page"))}
              ?hidden=${mode !== "tasks"}
              @caffold:tasks-presentation-change=${this.presentationChange}
            ></caffold-tasks-page>
            <caffold-bots-page
              ${drawn(this.parts.of("bots-page"))}
              ?hidden=${mode !== "bots"}
              @caffold:bot-task-select=${this.openBotTask}
              @caffold:bots-presentation-change=${this.presentationChange}
            ></caffold-bots-page>
            <caffold-notes-workspace
              ${drawn(this.parts.of("notes-workspace"))}
              ?hidden=${mode !== "notes"}
              @caffold:notes-presentation-change=${this.presentationChange}
            ></caffold-notes-workspace>
            <caffold-settings-workspace
              ${drawn(this.parts.of("settings-workspace"))}
              ?hidden=${mode !== "settings"}
              @caffold:settings-presentation-change=${this.presentationChange}
            ></caffold-settings-workspace>
          </div>
          <div
            class="task-workspace-navigation-fade"
            ${drawn(this.parts.of("navigation-fade"))}
          ></div>
          <caffold-task-workspace-navigation
            ${drawn(this.parts.of("navigation"))}
            @caffold:workspace-navigation-intent=${this.chooseTab}
          ></caffold-task-workspace-navigation>
        </div>
      </section>
      <caffold-task-archived-delete-dialog
        ${drawn(this.parts.of("archived-delete-dialog"))}
        @caffold:task-archived-delete-confirmed=${this.deleteArchivedTasks}
      ></caffold-task-archived-delete-dialog>
      <caffold-conversation-switcher-dialog
        ${drawn(this.parts.of("conversation-switcher-dialog"))}
        @caffold:conversation-switcher-select=${this.openSelectedConversation}
      ></caffold-conversation-switcher-dialog>
      <caffold-codex-runtime-restart-dialog
        ${drawn(this.parts.of("codex-runtime-restart-dialog"))}
        @caffold:codex-runtime-restart-confirmed=${this.restartCodexRuntime}
      ></caffold-codex-runtime-restart-dialog>
      <caffold-codex-runtime-update-dialog
        ${drawn(this.parts.of("codex-runtime-update-dialog"))}
        @caffold:codex-runtime-update-confirmed=${this.updateCodexRuntime}
      ></caffold-codex-runtime-update-dialog>
      <caffold-codex-reset-credit-dialog
        ${drawn(this.parts.of("codex-reset-credit-dialog"))}
        @caffold:codex-reset-credit-confirmed=${this.consumeResetCredit}
      ></caffold-codex-reset-credit-dialog>
      <caffold-update-task-dialog
        ${drawn(this.parts.of("update-task-dialog"))}
        @caffold:task-create-intent=${this.startDialogTask}
      ></caffold-update-task-dialog>
      <caffold-language-server-install-dialog
        ${drawn(this.parts.of("language-server-install-dialog"))}
        @caffold:task-create-intent=${this.startDialogTask}
      ></caffold-language-server-install-dialog>
    `;
  }

  // A missing workspace or unavailable Task has no file tree to return to.
  // Keep the parent of the tree as the destination of Back.
  private get routeForControls() {
    if (this.mode === "bots" && this.route.files && !this.botsPage.filesOpen)
      return { ...this.route, path: "", view: "" };
    return this.mode === "tasks" &&
      this.presentation.taskDetailView === "absence"
      ? { kind: "tasks" as const, taskId: this.route.taskId }
      : this.route;
  }

  private requestParent() {
    this.dispatchEvent(
      new CustomEvent<RequestTasksRouteDetail>("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: {
          route: parentRoute(this.routeForControls) ?? { kind: "tasks" },
        },
      }),
    );
  }

  private taskNavigatorIntent(event: CustomEvent<TaskNavigatorIntentDetail>) {
    const intent = event.detail;
    if (intent?.type === "delete-archived-tasks") {
      this.archivedDeleteDialog.open(intent.target);
    }
  }

  private botListChange(event: CustomEvent<import("#app/api.js").Workspace[]>) {
    this.botsPage.listChanged(event.detail);
    this.voiceChat.groups = event.detail;
    this.updateSwitcher();
  }

  private updateSwitcher() {
    this.conversationSwitcherDialog.updateLists(this.switcherSnapshot());
  }

  private switcherSnapshot(): ConversationSwitcherSnapshot {
    return {
      bots: this.botNavigator.switcherList(),
      tasks: this.taskNavigator.switcherList(),
      openId: this.openConversationId,
    };
  }

  // The Task or Bot on screen. A navigator keeps its last selection while
  // another tab is shown, so only the route says what is open now.
  private get openConversationId() {
    return this.route.botId ?? this.route.taskId ?? "";
  }

  private chooseTab(event: CustomEvent<WorkspaceNavigationIntentDetail>) {
    event.stopPropagation();
    const tab = event.detail?.mode;

    // A wide navigator can scroll in place. A compact detail with a parent
    // asks the shell to navigate. An empty Tasks home also occupies the detail
    // pane, and a visible Notes pair keeps both documents in place.
    let detailInPlace = false;
    if (tab === this.selectedTab && tab === this.mode) {
      const pairShown =
        tab === "notes" &&
        this.notesWorkspace.sideBySide() &&
        this.detailPane.checkVisibility();
      detailInPlace =
        this.detailOpen &&
        !pairShown &&
        !window.matchMedia(WORKSPACE_MASTER_DETAIL_MEDIA_QUERY).matches &&
        Boolean(parentRoute(this.route));
      if (!detailInPlace) {
        if (tab === "notes" && !pairShown) {
          this.notesNavigator.scrollToTop();
        } else if (tab === "settings") {
          this.settingsNavigator.scrollToTop();
        } else if (tab === "bots") {
          this.botNavigator.scrollToTop();
        } else if (tab === "tasks") {
          this.taskNavigator.scrollToTop();
        }
        return;
      }
    }

    // Where a tab opens the first time it is used, before it has a route to
    // return to.
    const fallbackRoute =
      tab === "notes"
        ? { kind: "notes", noteId: "" }
        : tab === "settings"
          ? { kind: "settings", section: "" }
          : { kind: tab === "bots" ? "bots" : "tasks" };
    this.dispatchEvent(
      new CustomEvent<RequestWorkspaceTabDetail>(
        "caffold:request-workspace-tab",
        {
          bubbles: true,
          composed: true,
          detail: { tab, fallbackRoute, detailInPlace },
        },
      ),
    );
  }

  private presentationChange(event: Event) {
    if (event.target !== event.currentTarget) {
      return;
    }
    event.stopPropagation();
    this.syncPresentationState();
  }

  private deleteArchivedTasks(
    event: CustomEvent<TaskArchivedDeleteConfirmedDetail>,
  ) {
    event.stopPropagation();
    void this.taskNavigator.deleteThreads(event.detail.taskIds);
  }

  private openBotTask(event: HTMLElementEventMap["caffold:bot-task-select"]) {
    event.stopPropagation();
    this.openSwitchedTask(event.detail);
  }

  private openSelectedConversation(
    event: CustomEvent<ConversationSwitcherSelectDetail>,
  ) {
    event.stopPropagation();
    const { tab, id, recovery } = event.detail;
    if (tab === "tasks") {
      this.openSwitchedTask({ taskId: id, recovery });
      return;
    }
    this.switchedConversationToFocus = id;
    this.dispatchEvent(
      new CustomEvent<RequestTasksRouteDetail>("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: { route: { kind: "bots", botId: id } },
      }),
    );
  }

  private restartCodexRuntime(event: Event) {
    event.stopPropagation();
    void this.codexStatusLifecycle.requestRuntimeRestart();
  }

  private updateCodexRuntime(event: Event) {
    event.stopPropagation();
    void this.codexStatusLifecycle.requestRuntimeUpdate();
  }

  private consumeResetCredit(
    event: CustomEvent<CodexResetCreditConfirmedDetail>,
  ) {
    event.stopPropagation();
    void this.codexStatusLifecycle.requestResetCredit(
      event.detail?.creditId ?? null,
    );
  }

  // The update and language server install Tasks start the way Start Task
  // does, through the Tasks page, which opens them once created.
  private startDialogTask(event: CustomEvent<TaskStartIntent>) {
    const intent = event.detail;
    if (intent?.type !== "start") {
      return;
    }
    event.stopPropagation();
    const completion = this.tasksPage.startTaskCreation(
      intent.request,
      intent.submission,
    );
    intent.accepted = Boolean(completion);
    intent.completion = completion;
  }

  private setClaudeRestartState(state: { state: string; message: string }) {
    this.claudeRestartState = state;
    this.settingsWorkspace.setClaudeRestartState(this.claudeRestartState);
  }

  // Confirmed by the person in the dialog; every state this passes through is
  // shown on the settings page that asked.
  private async restartClaudeRunner(event: Event) {
    event.stopPropagation();
    this.setClaudeRestartState({
      state: "restarting",
      get message() {
        return translate(copy.restartingClaudeRunner);
      },
    });
    try {
      await restartClaudeRuntime();
      this.setClaudeRestartState({
        state: "restarted",
        get message() {
          return translate(
            copy.claudeRunnerRestartedConversationsResumeAsTheirTasksAre,
          );
        },
      });
    } catch (error) {
      this.setClaudeRestartState({
        state: "failed",
        get message() {
          return error instanceof Error
            ? error.message
            : translate(copy.restartFailed);
        },
      });
    }
  }

  private setCodexRestartState(state: CodexRuntimeRequestState | null) {
    this.performUpdate();
    this.codexRestartState = state ?? { state: "idle", message: "" };
    this.settingsWorkspace.setCodexRestartState(this.codexRestartState);
  }

  private setCodexUpdateState(state: CodexRuntimeRequestState | null) {
    this.performUpdate();
    this.codexUpdateState = state ?? { state: "idle", message: "" };
    this.settingsWorkspace.setCodexUpdateState(this.codexUpdateState);
  }

  private setCodexResetCreditState(state: CodexResetCreditRequestState) {
    this.performUpdate();
    this.codexResetCreditState = state;
    this.settingsWorkspace.setCodexResetCreditState(state);
  }

  private setCodexRuntimeAction(action: string | null) {
    this.performUpdate();
    this.codexRuntimeAction = action ?? "idle";
    this.settingsWorkspace.setCodexRuntimeAction(this.codexRuntimeAction);
  }

  private openSwitchedTask({
    taskId = "",
    recovery = false,
  }: Pick<ParsedRoute, "taskId" | "recovery"> = {}) {
    if (!taskId) {
      return;
    }
    this.switchedConversationToFocus = taskId;
    this.dispatchEvent(
      new CustomEvent<RequestTasksRouteDetail>("caffold:request-tasks-route", {
        bubbles: true,
        composed: true,
        detail: {
          route: {
            kind: "tasks",
            taskId,
            ...(recovery ? { recovery: true } : {}),
          },
          switchedTask: true,
        },
      }),
    );
  }

  /**
   * Put focus where the newly opened Task or Bot is once navigation settles.
   *
   * A control the person can still see keeps the focus it just had. Anything
   * else — a compact layout that replaced the list, or a row in a dialog that
   * has since closed — hands focus to the conversation's screen.
   */
  private focusOpenedConversation(
    id: string,
    control: (HTMLElement & { disabled?: boolean }) | null = null,
  ) {
    const focusDestination = () => {
      if (!this.isConnected || !id || this.openConversationId !== id) {
        return;
      }
      if (
        control &&
        window.matchMedia(WORKSPACE_MASTER_DETAIL_MEDIA_QUERY).matches
      ) {
        if (control.isConnected && !control.disabled) {
          control.focus({ preventScroll: true });
        }
        return;
      }
      if (this.mode === "tasks") {
        this.tasksPage.focusActionHintDestination();
      } else {
        this.workspaceSurface.focus({ preventScroll: true });
      }
    };

    const navigationFinished = window.navigation?.transition?.finished;
    if (navigationFinished) {
      void navigationFinished.then(focusDestination, () => {});
      return;
    }
    queueMicrotask(focusDestination);
  }

  private updateChrome() {
    this.syncPresentationState();
    this.navigation.setMode(this.selectedTab);
  }

  private syncRouteControls() {
    const taskRoute =
      this.mode === "tasks" || this.mode === "bots"
        ? this.routeForControls
        : null;
    const target = taskRoute ? routeTarget(taskRoute) : null;
    const domain = routeDomain(taskRoute);
    // One Back stands at the top while the Task list is out of sight: a
    // commit's heading leaves its own to this one.
    this.backToLog = domain === "git" && target === "commit";
    this.showBack =
      target === "new" ||
      target === "calendar" ||
      target === "voice-chat" ||
      Boolean(
        (taskRoute?.taskId ||
          taskRoute?.botId ||
          taskRoute?.workspaceId ||
          taskRoute?.sectionId) &&
          (domain
            ? target === "list" || this.backToLog
            : target !== "review-file"),
      );
  }

  private syncPresentationState() {
    const tasks = this.tasksPage;
    const notes = this.notesWorkspace.dataset;
    this.presentation = {
      tasksView:
        this.mode === "bots"
          ? this.route?.botId ||
            this.route?.workspaceId ||
            this.route?.calendar ||
            this.route?.voiceChat
            ? "detail"
            : this.route?.new
              ? "new"
              : "home"
          : (tasks.dataset.tasksView ?? "home"),
      taskListState: tasks.dataset.taskListState ?? "loading",
      taskDetailView: tasks.dataset.taskDetailView ?? "conversation",
      taskDetailPresentation: tasks.dataset.taskDetailPresentation ?? "reading",
      taskDetailHeaderHidden: tasks.hasAttribute(
        "data-task-detail-header-hidden",
      ),
      taskDetailFileOpen:
        this.mode === "bots"
          ? Boolean(this.botsPage.filesOpen && this.route.path)
          : tasks.hasAttribute("data-task-detail-file-open"),
      botBrowserOpen: this.mode === "bots" && this.botsPage.browserOpen,
      notesView: notes.notesView ?? "list",
      notesPicker: notes.notesPicker ?? "",
      settingsView: this.settingsWorkspace.dataset.settingsView ?? "list",
    };

    this.syncRouteControls();
    this.syncNavigationPane();
  }

  private resizeNavigationPane(event: CustomEvent<PaneResizeDetail>) {
    event.stopPropagation();
    if (event.detail.phase === "start") {
      this.classList.add("is-resizing-navigation-pane");
      return;
    }
    if (event.detail.phase === "end") {
      this.classList.remove("is-resizing-navigation-pane");
      return;
    }
    if (event.detail.phase === "update") {
      this.applyNavigationPaneWidth();
    }
  }

  private applyNavigationPaneWidth() {
    this.style.setProperty(
      "--task-workspace-master-width",
      `${this.masterResizer.value}px`,
    );
  }

  // Whether the detail pane has something open, which is also the side the
  // single-pane layout shows. The navigation pane collapses only then.
  private syncNavigationPane() {
    const presentation = this.presentation;
    const tasksView = presentation.tasksView;
    this.detailOpen =
      this.mode === "notes"
        ? presentation.notesView !== "list"
        : this.mode === "settings"
          ? presentation.settingsView === "detail"
          : this.taskStoreTakeover ||
            tasksView === "new" ||
            tasksView === "detail" ||
            tasksView === "recovery" ||
            (this.mode === "tasks" &&
              tasksView === "home" &&
              presentation.taskListState === "empty");
    this.navigationPaneCollapsed =
      this.detailOpen &&
      this.masterResizer.collapsed &&
      !(this.mode === "notes" && this.notesWorkspace.sideBySide());
    this.syncSidePaneToggle();
  }

  private navigationSidePane(): SidePane {
    if (this.mode === "notes" && this.notesWorkspace.sideBySide()) {
      return {
        get label() {
          return translate(copy.navigationPane);
        },
        beside: false,
        collapsible: false,
        collapsed: false,
      };
    }
    const collapsible = this.detailOpen;
    return {
      get label() {
        return translate(copy.navigationPane);
      },
      beside: window.matchMedia(WORKSPACE_MASTER_DETAIL_MEDIA_QUERY).matches,
      collapsible,
      collapsed: collapsible && this.masterResizer.collapsed,
      setCollapsed: (collapsed) => {
        this.masterResizer.setCollapsed(collapsed);
        this.syncNavigationPane();
      },
    };
  }

  // A code surface replaces the navigation pane with its own file tree, so the
  // toggle serves that tree while one is shown.
  private showsCodeSurface() {
    if (this.mode === "bots") return this.botsPage.filesOpen;
    return (
      this.mode === "tasks" &&
      this.presentation.taskDetailPresentation === "code"
    );
  }

  private currentSidePane(): SidePane | null {
    if (
      this.presentation.botBrowserOpen ||
      (this.mode === "bots" && this.botsPage.boardOpen)
    )
      return null;
    if (this.mode === "bots" && this.botsPage.filesOpen)
      return this.botsPage.sidePane();
    return this.showsCodeSurface()
      ? this.tasksPage.sidePane()
      : this.navigationSidePane();
  }

  private toggleSidePane() {
    const pane = this.currentSidePane();
    if (!pane?.collapsible) {
      return;
    }
    pane.setCollapsed?.(!pane.collapsed);
    this.syncSidePaneToggle();
  }

  /**
   * Show the toggle wherever its pane sits beside the detail, unless the
   * compact Back is using the same corner. It stays in place while nothing is
   * open to collapse for, so the header it sits over never shifts.
   */
  private syncSidePaneToggle() {
    const pane = this.currentSidePane();
    this.sidePaneToggleState =
      pane && this.sidePaneToggleShown(pane)
        ? {
            shown: true,
            enabled: pane.collapsible,
            expanded: !pane.collapsed,
            get label() {
              return translate(pane.collapsed ? copy.showPane : copy.hidePane, {
                pane: pane.label,
              });
            },
            side:
              !this.showsCodeSurface() && !pane.collapsed
                ? "navigation"
                : "detail",
          }
        : { ...this.sidePaneToggleState, shown: false, side: "" };
    this.draw();
  }

  private sidePaneToggleShown(pane: SidePane) {
    const compactRouteControlsShown =
      this.showBack &&
      !window.matchMedia(WORKSPACE_MASTER_DETAIL_MEDIA_QUERY).matches;
    return pane.beside && !compactRouteControlsShown;
  }

  // A screen that connects while the workspace first draws reports in before
  // that drawing ends; the workspace reads every screen again right after.
  private draw() {
    if (!this.hasUpdated) {
      return;
    }
    this.requestUpdate();
    this.performUpdate();
  }

  // The children are drawn the first time one is needed, which can be before
  // the workspace is in the document.
  private child<T extends Element>(name: string) {
    this.performUpdate();
    return this.parts.get(name) as T;
  }

  private get workspaceSurface() {
    return this.child<HTMLElement>("surface");
  }

  private get masterDetail() {
    return this.child<HTMLElement>("master-detail");
  }

  private get masterPane() {
    return this.child<HTMLElement>("master-pane");
  }

  private get detailPane() {
    return this.child<HTMLElement>("detail-pane");
  }

  private get navigationFade() {
    return this.child<HTMLElement>("navigation-fade");
  }

  private get masterResizer() {
    return this.child<CaffoldPaneResizer>("master-resizer");
  }

  private get notesNavigator() {
    return this.child<CaffoldNotesNavigator>("notes-navigator");
  }

  private get settingsNavigator() {
    return this.child<CaffoldSettingsNavigator>("settings-navigator");
  }

  private get notesWorkspace() {
    return this.child<CaffoldNotesWorkspace>("notes-workspace");
  }

  private get settingsWorkspace() {
    return this.child<CaffoldSettingsWorkspace>("settings-workspace");
  }

  private get navigation() {
    return this.child<CaffoldTaskWorkspaceNavigation>("navigation");
  }

  private get archivedDeleteDialog() {
    return this.child<CaffoldTaskArchivedDeleteDialog>(
      "archived-delete-dialog",
    );
  }

  private get conversationSwitcherDialog() {
    return this.child<CaffoldConversationSwitcherDialog>(
      "conversation-switcher-dialog",
    );
  }

  private get codexRuntimeUpdateDialog() {
    return this.child<CaffoldCodexRuntimeUpdateDialog>(
      "codex-runtime-update-dialog",
    );
  }

  private get codexResetCreditDialog() {
    return this.child<CaffoldCodexResetCreditDialog>(
      "codex-reset-credit-dialog",
    );
  }

  private get updateTaskDialog() {
    return this.child<CaffoldUpdateTaskDialog>("update-task-dialog");
  }

  private get languageServerInstallDialog() {
    return this.child<CaffoldLanguageServerInstallDialog>(
      "language-server-install-dialog",
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-workspace": CaffoldTaskWorkspace;
  }

  interface HTMLElementEventMap {
    "caffold:bot-task-select": CustomEvent<{
      taskId: string;
      recovery: boolean;
    }>;
    [LIVE_CONNECTION_REPORT_EVENT]: CustomEvent<LiveConnectionReport>;
    "caffold:request-workspace-tab": CustomEvent<RequestWorkspaceTabDetail>;
  }
}
