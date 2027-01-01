import { html } from "lit";
import { customElement } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  checkCaffoldUpdate,
  getCaffoldUpdate,
  getHealth,
  type Health,
  sendForegroundRecoveryDiagnostics,
} from "#app/api.js";
import { BUILD_INFO } from "#app/build-info.js";
import { refreshHostLocale } from "#app/host-locale.js";
import {
  KeyboardContexts,
  KeyboardNavigationController,
  mergeKeyboardNavigationContexts,
} from "#app/keyboard-navigation.js";
import { message as translate } from "#app/localization.js";
import { copy } from "./layout.locale.js";
import "#app/keyboard-navigation/components/presentation.js";
import "#app/keyboard-navigation/components/shortcut-dialog.js";
import type { CaffoldKeyboardShortcutDialog } from "#app/keyboard-navigation/components/shortcut-dialog.js";
import {
  type ParsedRoute,
  parseRoute,
  routeEquals,
  routeTarget,
  routeUrl,
} from "#app/navigation-routes.js";
import { CAFFOLD_ORIGIN_REACHABLE_EVENT } from "#app/origin-reachability.js";
import { applyServerIdentity } from "#app/server-identity.js";
import { getSettings } from "#app/settings.js";
import { containsAcrossShadowRoots } from "#app/shadow-roots.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "./(task-workspace)/layout.js";
import type { CaffoldTaskWorkspace } from "./(task-workspace)/layout.js";
import { LIVE_CONNECTION_REPORT_EVENT } from "./(task-workspace)/live-updates.js";
import { OPEN_SETTINGS_EVENT } from "./(task-workspace)/open-settings-event.js";
import {
  ABOUT_STATUS_REFRESH_REQUEST_EVENT,
  CAFFOLD_UPDATE_CHECK_REQUEST_EVENT,
  type CaffoldUpdateSnapshot,
} from "./(task-workspace)/settings/about/page.js";
import {
  CAFFOLD_BUILD_MISMATCH_RELOAD_EVENT,
  type CaffoldBuildMismatchAlert,
} from "./components/build-mismatch-alert.js";
import {
  CAFFOLD_UPDATE_LATER_EVENT,
  CAFFOLD_UPDATE_RELOAD_EVENT,
  type CaffoldUpdateDialog,
} from "./components/update-dialog.js";
import "./components/update-result-dialog.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import type { CaffoldUpdateResultDialog } from "./components/update-result-dialog.js";
import {
  FOREGROUND_RECOVERY_PRESENTATION,
  ForegroundRecoveryLifecycle,
  type ForegroundRecoveryRequest,
  type ForegroundRecoverySnapshot,
} from "./foreground-recovery.js";
import {
  type HistoryBrowser,
  type HistoryEntry,
  type HistoryRecord,
  NAVIGATION_HISTORY_ACTION,
  NavigationHistory,
  type WorkspaceIntent,
  type WorkspacePlan,
} from "./navigation-history.js";
import {
  PwaUpdateLifecycle,
  type PwaUpdateProgress,
} from "./pwa-update-lifecycle.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./layout.css.js";

export interface RequestTasksRouteDetail {
  route: ParsedRoute;
  correction?: boolean;
  switchedTask?: boolean;
}

// The Navigation API as far as the shell and the workspace use it; TypeScript's
// DOM types do not have it yet.
declare global {
  interface NavigateEvent extends Event {
    readonly canIntercept: boolean;
    readonly navigationType: string;
    readonly hashChange: boolean;
    readonly downloadRequest: string | null;
    readonly destination: { readonly url: string };
    intercept(options: { handler?(): Promise<void> }): void;
  }

  interface Navigation extends EventTarget {
    readonly transition: { readonly finished: Promise<unknown> } | null;
    readonly currentEntry?: { readonly index: number } | null;
  }

  interface Window {
    readonly navigation?: Navigation;
  }
}

// What the PWA update lifecycle says: whether it is still checking, and the
// build it has prepared for this window.
interface PwaUpdateStatus {
  state: "checking" | "ready" | "settled";
  progress: PwaUpdateProgress;
  preparedUpdate: { ready: boolean; buildId: string | null };
  diagnostics: ReturnType<typeof normalizePwaUpdateDiagnostics>;
}

/** Which failed update this browser has told, so it tells each one once. */
const SEEN_UPDATE_RESULT_KEY = "caffold:update-result-seen";

/** Where each workspace tab reopens, kept for this browser tab across reloads. */
const TAB_ROUTES_KEY = "caffold:workspace-tab-routes";

/**
 * The application: the workspace, the bootstrap failure that stands in for
 * it, the foreground recovery notice, the Caffold update and build mismatch
 * notices, and the keyboard navigation over all of it. It owns the browser
 * history and routes every navigation into the workspace.
 */
@customElement("caffold-app-shell")
export class CaffoldAppShell extends CaffoldElement {
  static override styles = [
    scopedStyle(actionIcon, ".app-bootstrap-retry-icon"),
    scopedStyle(
      busySpin,
      ".app-foreground-recovery > .app-foreground-recovery-spinner",
    ),
    scopedStyle(buttonStyle, ".app-bootstrap-retry"),
    styles,
  ];

  pwaUpdateLifecycle!: PwaUpdateLifecycle;
  foregroundRecoveryLifecycle!: ForegroundRecoveryLifecycle;
  foregroundRecoverySnapshot: ForegroundRecoverySnapshot | null = null;
  actionHints: object | null = null;
  private keyboardNavigation!: KeyboardNavigationController;
  private started = false;
  private currentRoute: ParsedRoute | null = null;
  private readonly navigationHistory = new NavigationHistory();
  // History-only browsers expose the total length, including Forward entries.
  // Keep the oldest surviving depth when a push evicts entries in this visit.
  private historyVisit = performance.timeOrigin;
  private firstRetainedDepth = 0;
  private initialPath = "";
  private bootstrapError: { message?: string } | null = null;
  private healthRequest: Promise<Health> | null = null;
  private buildHealth: Health | null = null;
  private caffoldUpdate: CaffoldUpdateSnapshot | null = null;
  private caffoldUpdateRead: Promise<void> | null = null;
  private caffoldUpdateCheck: Promise<void> | null = null;
  private caffoldUpdateGeneration = 0;
  private readonly presentedUpdateBuildIds = new Set<string | null>();
  private pwaUpdateStatus: PwaUpdateStatus = {
    state: "checking",
    progress: null,
    preparedUpdate: { ready: false, buildId: null },
    diagnostics: normalizePwaUpdateDiagnostics(null),
  };

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly workspace = new DrawnRef<CaffoldTaskWorkspace>(this);
  private readonly bootstrapErrorPanel = new DrawnRef<HTMLElement>(this);
  private readonly foregroundRecoveryNotice = new DrawnRef<HTMLElement>(this);
  private readonly updateDialog = new DrawnRef<CaffoldUpdateDialog>(this);
  private readonly updateResultDialog = new DrawnRef<CaffoldUpdateResultDialog>(
    this,
  );
  private readonly buildMismatchAlert = new DrawnRef<CaffoldBuildMismatchAlert>(
    this,
  );
  private readonly keyboardShortcutDialog =
    new DrawnRef<CaffoldKeyboardShortcutDialog>(this);
  private readonly originReachable = () => {
    void this.foregroundRecoveryLifecycle.reportOriginReachable();
  };

  override connectedCallback() {
    super.connectedCallback();
    void refreshHostLocale();
    if (this.started) {
      window.addEventListener(
        CAFFOLD_ORIGIN_REACHABLE_EVENT,
        this.originReachable,
      );
      this.pwaUpdateLifecycle.connect();
      this.foregroundRecoveryLifecycle.connect();
      this.keyboardNavigation.connect();
      queueMicrotask(() => {
        void this.foregroundRecoveryLifecycle.requestForegroundRecovery();
      });
      return;
    }

    this.started = true;
    this.performUpdate();
    this.keyboardNavigation = new KeyboardNavigationController({
      workspace: this,
      collectKeyboardNavigationContexts: () =>
        this.keyboardNavigationContexts(),
      shortcutDialog: this.keyboardShortcutDialog.value,
      afterActionHintActivation: (target) =>
        this.taskWorkspace.afterActionHintActivation(target),
      openConversationSwitcher: () =>
        this.taskWorkspace.openConversationSwitcher(),
      toggleTerminal: () => this.taskWorkspace.toggleTerminal(),
      toggleSidePane: () => this.taskWorkspace.toggleSidePaneFromKeyboard(),
      readSettings: () => getSettings(),
    });
    this.actionHints = this.keyboardNavigation.actionHints;
    this.keyboardNavigation.connect();

    this.pwaUpdateLifecycle = new PwaUpdateLifecycle({
      currentBuildId: BUILD_INFO.id,
      onReloadReady: () => window.location.reload(),
      onStatusChange: (status: Partial<PwaUpdateStatus> | null) =>
        this.applyPwaUpdateStatus(status),
    });

    this.foregroundRecoveryLifecycle = new ForegroundRecoveryLifecycle({
      onRecover: (request) => this.recoverForeground(request),
      onStateChange: (snapshot) =>
        this.applyForegroundRecoverySnapshot(snapshot),
      onSuspend: () => this.taskWorkspace.suspendForeground(),
      diagnostics: {
        send: (records) => sendForegroundRecoveryDiagnostics(records),
      },
    });
    window.addEventListener(
      CAFFOLD_ORIGIN_REACHABLE_EVENT,
      this.originReachable,
    );
    this.foregroundRecoverySnapshot =
      this.foregroundRecoveryLifecycle.snapshot();

    this.addEventListener(ABOUT_STATUS_REFRESH_REQUEST_EVENT, (event) => {
      event.stopPropagation();
      void this.refreshAboutStatus().catch(() => {});
    });

    const initialRoute = parseRoute(window.location.href);
    this.navigationHistory.restoreTabRoutes(storedTabRoutes());
    // The entries this writes are the shell's own scaffolding, so they go in
    // while nothing is listening for navigation.
    const destination =
      initialRoute &&
      this.navigationHistory.arrive(
        initialRoute,
        this.readEntryRecord(),
        "initial",
        this.historyBrowser(),
      );
    this.installNavigationHandlers();

    if (destination) {
      this.keyboardNavigation.routeWillChange();
      this.currentRoute = destination.route;
      this.taskWorkspace.prepareRoute(destination.route, {
        defaultCwdPath: this.initialPath,
        selectedTab: destination.tab,
        noteBackTarget: this.navigationHistory.noteBackTarget,
      });
    }

    this.addEventListener("caffold:open-tasks", () => {
      this.navigateToRoute({ kind: "tasks" });
    });
    this.addEventListener(OPEN_SETTINGS_EVENT, (event) => {
      this.navigateToRoute({
        kind: "settings",
        section: event.detail?.section ?? "",
      });
    });
    this.addEventListener("caffold:open-about", () => {
      this.navigateToRoute({ kind: "settings", section: "about" });
    });
    this.addEventListener("caffold:request-tasks-route", (event) => {
      const request = event.detail;
      this.navigateToRoute(request?.route, {
        correction: Boolean(request?.correction),
        switchedTask: request?.switchedTask,
      });
    });
    this.addEventListener("caffold:request-settings-route", (event) => {
      this.navigateToRoute(event.detail?.route);
    });
    this.addEventListener("caffold:request-workspace-route", (event) => {
      this.navigateToRoute(event.detail?.route);
    });
    this.addEventListener("caffold:browser-leave", () => {
      this.navigate({ type: "close-browser" });
    });
    this.addEventListener("caffold:request-note-back", () => {
      this.navigate({ type: "note-back" });
    });
    this.addEventListener("caffold:request-workspace-tab", (event) => {
      const request = event.detail;
      if (request?.tab) {
        this.navigate({
          type: "select-tab",
          route: request.fallbackRoute,
          tab: request.tab,
          detailInPlace: request.detailInPlace,
        });
      }
    });
    this.addEventListener(CAFFOLD_UPDATE_RELOAD_EVENT, (event) => {
      event.stopPropagation();
      this.pwaUpdateLifecycle.activatePreparedUpdate();
    });
    this.addEventListener(CAFFOLD_UPDATE_LATER_EVENT, (event) => {
      event.stopPropagation();
    });
    this.addEventListener(CAFFOLD_UPDATE_CHECK_REQUEST_EVENT, (event) => {
      event.stopPropagation();
      void this.checkCaffoldUpdate();
    });
    this.addEventListener(CAFFOLD_BUILD_MISMATCH_RELOAD_EVENT, (event) => {
      event.stopPropagation();
      window.location.reload();
    });
    this.addEventListener("caffold:task-transport-status", (event) => {
      event.stopPropagation();
      this.foregroundRecoveryLifecycle.setTargets(event.detail?.targets);
    });
    this.addEventListener(LIVE_CONNECTION_REPORT_EVENT, (event) => {
      event.stopPropagation();
      this.foregroundRecoveryLifecycle.reportLiveConnection(event.detail);
    });

    void this.pwaUpdateLifecycle.start();
    document.dispatchEvent(new Event("caffold:startup-ready"));
    void this.bootstrap();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener(
      CAFFOLD_ORIGIN_REACHABLE_EVENT,
      this.originReachable,
    );
    this.pwaUpdateLifecycle.disconnect();
    this.foregroundRecoveryLifecycle.disconnect();
    this.keyboardNavigation.disconnect();
  }

  updateBuildStatus(health: Health | null | undefined) {
    this.buildHealth = health ?? null;
    this.taskWorkspace.setBuildStatus(this.buildHealth);
    this.pwaUpdateLifecycle.setServerBuildId(this.buildHealth?.buildId);
    this.draw();
  }

  setBootstrapError(error: { message?: string } | null) {
    this.bootstrapError = error;
    this.draw();
  }

  // A requested route decides its own history treatment from where it stands
  // relative to the current one. `correction` marks the requests that only
  // refine the current destination, such as canonicalizing a URL or leaving a
  // subject that turned out to be unreachable.
  navigateToRoute(
    route: ParsedRoute | null | undefined,
    options: Pick<RequestTasksRouteDetail, "correction" | "switchedTask"> = {},
  ) {
    if (!route) {
      return false;
    }
    if (options.correction) {
      return this.navigate({ type: "correct-route", route });
    }
    return this.navigate({
      type: options.switchedTask ? "switch-task" : "open-route",
      route,
    });
  }

  private navigate(intent: WorkspaceIntent) {
    return this.openPlannedRoute(
      this.navigationHistory.plan(intent),
      intent.type === "follow-link",
    );
  }

  private openPlannedRoute(
    { entries, destination }: WorkspacePlan,
    fromLink = false,
  ) {
    if (!this.navigationHistory.ready || !destination) {
      return false;
    }
    this.keyboardNavigation.routeWillChange();
    if (this.navigationHistory.apply(entries, this.historyBrowser())) {
      void this.applyRoute(destination.route, {
        keyboardPrepared: true,
        fromLink,
      });
    }
    return true;
  }

  actionHintScope() {
    return mergeActionHintScopes(
      this.hints.scope(),
      this.buildMismatchAlert.value?.actionHintScope(),
      this.taskWorkspace.actionHintScope(),
    );
  }

  keyboardNavigationContexts() {
    return mergeKeyboardNavigationContexts(
      this.keyboard.workspace("workspace", {
        actionHints: () => this.actionHintScope(),
        scroll: () => this.taskWorkspace.scrollSurfaceScope(),
        editing: {
          escapeTarget: (editable: Element | null) =>
            containsAcrossShadowRoots(this.taskWorkspace, editable)
              ? this.taskWorkspace.actionHintEditingEscapeTarget(editable)
              : null,
        },
      }),
      this.updateDialog.value?.keyboardNavigationContexts() ?? [],
      this.updateResultDialog.value?.keyboardNavigationContexts() ?? [],
      this.keyboardShortcutDialog.value?.keyboardNavigationContexts() ?? [],
      this.taskWorkspace.keyboardNavigationContexts(),
    );
  }

  protected override updated() {
    const trigger = this.foregroundRecoverySnapshot?.lastTrigger ?? "";
    if (this.dataset.foregroundRecoveryTrigger !== trigger) {
      this.dataset.foregroundRecoveryTrigger = trigger;
    }
  }

  override render() {
    const error = this.bootstrapError;
    const recovery =
      this.foregroundRecoverySnapshot?.presentation ??
      FOREGROUND_RECOVERY_PRESENTATION.NONE;
    const unavailable =
      recovery === FOREGROUND_RECOVERY_PRESENTATION.UNAVAILABLE;
    const offline = recovery === FOREGROUND_RECOVERY_PRESENTATION.OFFLINE;
    const serverId = this.buildHealth?.buildId;
    const mismatch = Boolean(
      serverId &&
        serverId !== BUILD_INFO.id &&
        this.pwaUpdateStatus.state === "settled",
    );

    return html`
      <main class="app-main" aria-label=${translate(copy.workspace)}>
        <caffold-task-workspace
          ${drawn(this.workspace)}
          ?hidden=${Boolean(error)}
        ></caffold-task-workspace>
        <section
          ${drawn(this.bootstrapErrorPanel)}
          class="app-bootstrap-error"
          role="alert"
          ?hidden=${!error}
        >
          <h1>${translate(copy.caffoldUnavailable)}</h1>
          <p data-bootstrap-error-message>${error?.message ?? ""}</p>
          <button
            ${this.hints.button({
              id: "app:bootstrap:retry",
              label: translate(copy.retry),
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              owner: () => this.bootstrapErrorPanel.value,
              clipRoots: () => [this.bootstrapErrorPanel.value],
            })}
            type="button"
            class="app-bootstrap-retry"
            data-action="retry-bootstrap"
            @click=${this.retryBootstrap}
          >${inlineIcon("RefreshCw", "", "app-bootstrap-retry-icon")}${translate(copy.retry)}</button>
        </section>
      </main>
      <div
        class="session-wait"
        ?hidden=${recovery !== FOREGROUND_RECOVERY_PRESENTATION.NONE}
      >
        <span><img src="/assets/icons/caffold.png" alt="" /></span>
        <div class="startup-track">
          <progress aria-label=${translate(copy.startupLoading)}></progress>
        </div>
      </div>
      <section
        ${drawn(this.foregroundRecoveryNotice)}
        class="app-foreground-recovery"
        role="status"
        aria-live="polite"
        data-recovery-state=${recovery}
        ?hidden=${
          recovery === FOREGROUND_RECOVERY_PRESENTATION.NONE || Boolean(error)
        }
      >
        <span
          class="app-foreground-recovery-spinner"
          aria-hidden="true"
          ?hidden=${unavailable || offline}
        ></span>
        <span
          class="app-foreground-recovery-icon"
          data-foreground-recovery-icon
          ?hidden=${!unavailable && !offline}
        >${inlineIcon(
          "TriangleAlert",
          translate(copy.connectionIssue),
          "app-foreground-recovery-icon-svg",
        )}</span>
        <span data-foreground-recovery-message>${
          offline
            ? translate(copy.noNetworkConnectionWaitingReconnect)
            : unavailable
              ? translate(copy.caffoldServerUnavailable)
              : translate(copy.reconnectingCaffoldServer)
        }</span>
        <button
          ${this.hints.button({
            id: "app:foreground-recovery:retry",
            label: translate(copy.retry),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            owner: () => this.foregroundRecoveryNotice.value,
            clipRoots: () => [this.foregroundRecoveryNotice.value],
          })}
          type="button"
          data-action="retry-foreground-recovery"
          ?hidden=${!unavailable}
          @click=${this.retryForegroundRecovery}
        >${inlineIcon("RefreshCw", "", "app-foreground-recovery-icon-svg")}${translate(copy.retry)}</button>
      </section>
      <caffold-update-dialog
        ${drawn(this.updateDialog)}
        .progress=${this.pwaUpdateStatus.progress}
      ></caffold-update-dialog>
      <caffold-update-result-dialog
        ${drawn(this.updateResultDialog)}
      ></caffold-update-result-dialog>
      <caffold-build-mismatch-alert
        ${drawn(this.buildMismatchAlert)}
        hidden
        .serverLabel=${
          mismatch ? this.buildHealth?.buildLabel || serverId || "" : ""
        }
      ></caffold-build-mismatch-alert>
      <caffold-keyboard-navigation-presentation
        ${this.keyboard.presentation()}
      ></caffold-keyboard-navigation-presentation>
      <caffold-keyboard-shortcut-dialog
        ${drawn(this.keyboardShortcutDialog)}
      ></caffold-keyboard-shortcut-dialog>
    `;
  }

  private retryBootstrap() {
    void this.bootstrap();
  }

  private retryForegroundRecovery() {
    void this.foregroundRecoveryLifecycle.requestManualRetry();
  }

  private refreshAboutStatus() {
    return Promise.all([this.readBuildHealth(), this.refreshCaffoldUpdate()]);
  }

  private readBuildHealth() {
    // About can enter before bootstrap finishes. Both callers share the read.
    if (this.healthRequest) return this.healthRequest;
    const request = getHealth()
      .then((health) => {
        this.updateBuildStatus(health);
        if (
          typeof health.serverName === "string" &&
          typeof health.serverIcon === "string"
        ) {
          applyServerIdentity({
            name: health.serverName,
            icon: health.serverIcon,
          });
        }
        return health;
      })
      .catch((error: unknown) => {
        this.updateBuildStatus(null);
        throw error;
      })
      .finally(() => {
        if (this.healthRequest === request) {
          this.healthRequest = null;
        }
      });
    this.healthRequest = request;
    return request;
  }

  /**
   * Asks whether a newer Caffold exists and how the last update ended. Both
   * opening Caffold and opening About ask; the server decides when to ask
   * GitHub again. A check under way answers at least as recently, so a read
   * that starts during one waits for it.
   */
  private refreshCaffoldUpdate() {
    if (this.caffoldUpdateCheck) {
      return this.caffoldUpdateCheck;
    }
    if (!this.caffoldUpdateRead) {
      const read: Promise<void> = this.requestCaffoldUpdate(
        getCaffoldUpdate,
      ).finally(() => {
        if (this.caffoldUpdateRead === read) {
          this.caffoldUpdateRead = null;
        }
      });
      this.caffoldUpdateRead = read;
    }
    return this.caffoldUpdateRead;
  }

  /**
   * Requests a manual check for About. The last answer stays on show
   * while the server checks or reports an active GitHub limit.
   */
  private checkCaffoldUpdate() {
    if (!this.caffoldUpdateCheck) {
      this.applyCaffoldUpdate({
        status: null,
        error: null,
        ...this.caffoldUpdate,
        checking: true,
      });
      const check: Promise<void> = this.requestCaffoldUpdate(
        checkCaffoldUpdate,
      ).finally(() => {
        if (this.caffoldUpdateCheck === check) {
          this.caffoldUpdateCheck = null;
        }
      });
      this.caffoldUpdateCheck = check;
    }
    return this.caffoldUpdateCheck;
  }

  /**
   * Only the request started last is answered on screen, so a read that left
   * before a check cannot replace the check's newer answer.
   */
  private requestCaffoldUpdate(
    ask: () => Promise<CaffoldUpdateSnapshot["status"]>,
  ) {
    const generation = ++this.caffoldUpdateGeneration;
    return ask()
      .then((status) => ({ checking: false, status, error: null }))
      .catch((error) => ({
        checking: false,
        status: null,
        error:
          error instanceof Error
            ? error.message
            : translate(copy.requestFailed),
      }))
      .then((snapshot: CaffoldUpdateSnapshot) => {
        if (generation === this.caffoldUpdateGeneration) {
          this.applyCaffoldUpdate(snapshot);
        }
      });
  }

  private applyCaffoldUpdate(snapshot: CaffoldUpdateSnapshot) {
    this.caffoldUpdate = snapshot;
    this.taskWorkspace.setCaffoldUpdate(snapshot);

    const attempt = snapshot.status?.lastAttempt;
    if (
      !attempt ||
      !["rolledBack", "restoreFailed"].includes(attempt.outcome) ||
      seenUpdateResult() === attempt.id
    ) {
      return;
    }
    rememberSeenUpdateResult(attempt.id);
    this.keyboardNavigation.cancelStoredMode("interaction-owner", {
      restoreFocus: false,
    });
    this.updateResultDialog.value?.open(attempt);
  }

  private installNavigationHandlers() {
    // On traversal, WebKit updates history.state after currententrychange.
    // popstate exposes the reached entry's record before a rewind continues.
    window.addEventListener("popstate", () =>
      this.arriveAtHistoryEntry("traversal"),
    );

    const navigation = window.navigation;
    if (navigation?.addEventListener) {
      navigation.addEventListener("navigate", (navigate) => {
        const event = navigate as NavigateEvent;
        if (this.navigationHistory.writing) {
          return;
        }
        if (
          !event.canIntercept ||
          event.navigationType === "reload" ||
          event.hashChange ||
          event.downloadRequest
        ) {
          return;
        }
        const destination = new URL(event.destination.url);
        if (destination.origin !== window.location.origin) {
          return;
        }
        const route = parseRoute(destination.href);
        if (!route) {
          return;
        }

        if (event.navigationType === "push" && event.cancelable) {
          const plan = this.navigationHistory.plan({
            type: "follow-link",
            route,
          });
          // Let the browser create the entry only when the link calls for a push.
          if (
            !this.navigationHistory.ready ||
            plan.entries[0]?.action !== NAVIGATION_HISTORY_ACTION.PUSH
          ) {
            event.preventDefault();
            this.openPlannedRoute(plan, true);
            return;
          }
        }

        // Keep the current document when the browser commits this navigation.
        event.intercept({});
      });

      navigation.addEventListener("currententrychange", (event) => {
        if ("navigationType" in event && event.navigationType === "traverse") {
          return;
        }
        this.arriveAtHistoryEntry("navigation");
      });
      return;
    }

    window.addEventListener("click", (event) => this.followHistoryLink(event));
  }

  // Without navigate interception, following an app link in a new document
  // would split one visit across two App Shells, each with its own first entry.
  private followHistoryLink(event: MouseEvent) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    const link = event
      .composedPath()
      .find((node) => node instanceof HTMLAnchorElement);
    if (
      !link?.hasAttribute("href") ||
      (link.target && link.target.toLowerCase() !== "_self") ||
      link.hasAttribute("download")
    ) {
      return;
    }
    const url = new URL(link.href);
    if (
      url.origin !== window.location.origin ||
      url.protocol !== window.location.protocol ||
      url.hash
    ) {
      return;
    }
    const route = parseRoute(url.href);
    if (!route) {
      return;
    }
    event.preventDefault();
    this.navigate({ type: "follow-link", route });
  }

  private arriveAtHistoryEntry(cause: "traversal" | "navigation") {
    const route = parseRoute(window.location.href);
    if (!route) {
      return;
    }
    const previousTab = this.navigationHistory.selectedTab;
    const previousNoteBackTarget = this.navigationHistory.noteBackTarget;
    const destination = this.navigationHistory.arrive(
      route,
      this.readEntryRecord(),
      cause,
      this.historyBrowser(),
    );
    if (
      destination &&
      ((cause === "navigation" && routeNamesListItem(destination.route)) ||
        !this.currentRoute ||
        !routeEquals(this.currentRoute, destination.route) ||
        previousTab !== destination.tab ||
        previousNoteBackTarget !== this.navigationHistory.noteBackTarget)
    ) {
      void this.applyRoute(destination.route, {
        fromLink: cause === "navigation",
      });
    }
  }

  private historyBrowser(): HistoryBrowser {
    const shell = this;
    return {
      get index() {
        return window.navigation?.currentEntry?.index;
      },
      get length() {
        return window.history.length;
      },
      get firstRetainedDepth() {
        return shell.firstRetainedDepth;
      },
      write: (entry, record) => this.writeHistoryEntry(entry, record),
      go: (distance) => window.history.go(distance),
      saveTabs: () => storeTabRoutes(this.navigationHistory.tabRoutes()),
      showAfterInterruptedWrite: (route) => void this.applyRoute(route),
    };
  }

  private readEntryRecord() {
    const record = window.history.state?.caffoldNavigation ?? null;
    if (record?.visit && record.visit !== this.historyVisit) {
      this.historyVisit = record.visit;
      this.firstRetainedDepth = 0;
      try {
        this.firstRetainedDepth =
          Number(
            window.sessionStorage.getItem(
              `caffold:history-start:${this.historyVisit}`,
            ),
          ) || 0;
      } catch {
        // The current document can still track evictions without session storage.
      }
    }
    return record;
  }

  // Both paths write through the History API. A chain of entries has to be
  // written synchronously and repeatedly, and state written this way is not
  // readable through `navigation.currentEntry`, so one writer keeps the record
  // in one place. History-only browsers also need the visit identifier to
  // recover the oldest surviving depth after a reload.
  private writeHistoryEntry(
    { route, action, browserPushed }: HistoryEntry,
    record: HistoryRecord,
  ) {
    const url = routeUrl(route);
    const historyOnly = window.navigation?.currentEntry?.index == null;
    const state = {
      caffoldNavigation: historyOnly
        ? { ...record, visit: this.historyVisit }
        : record,
    };
    if (action === NAVIGATION_HISTORY_ACTION.PUSH) {
      window.history.pushState(state, "", url);
    } else {
      window.history.replaceState(state, "", url);
    }

    if (
      historyOnly &&
      record.depth !== undefined &&
      (action === NAVIGATION_HISTORY_ACTION.PUSH || browserPushed)
    ) {
      // Immediately after appending there are no Forward entries, so length
      // tells us exactly which depths no longer exist, even across a reload.
      const first = record.depth - window.history.length + 1;
      if (first > this.firstRetainedDepth) {
        this.firstRetainedDepth = first;
        try {
          window.sessionStorage.setItem(
            `caffold:history-start:${this.historyVisit}`,
            String(first),
          );
        } catch {
          // The in-memory bound still applies until reload.
        }
      }
    }
  }

  private async bootstrap() {
    this.setBootstrapError(null);
    try {
      const health = await this.readBuildHealth();
      this.initialPath = health.initialPath ?? "";
      this.taskWorkspace.setServerPaths({
        root: health.root ?? "",
        homePath: health.homePath ?? null,
      });
      void this.refreshCaffoldUpdate();

      const route = parseRoute(window.location.href);
      if (route) {
        const [arrival] = performance.getEntriesByType(
          "navigation",
        ) as PerformanceNavigationTiming[];
        await this.applyRoute(route, {
          fromLink: !arrival || arrival.type === "navigate",
        });
      } else {
        this.navigateToRoute({ kind: "tasks" });
      }

      this.foregroundRecoveryLifecycle.connect();
      await this.foregroundRecoveryLifecycle.requestInitialActivation({
        discarded: Boolean(
          (document as Document & { wasDiscarded?: boolean }).wasDiscarded,
        ),
      });
    } catch (error) {
      this.updateBuildStatus(null);
      this.setBootstrapError(error as { message?: string });
    }
  }

  private async recoverForeground({
    activationRoute,
    initialActivation,
    isCurrent,
    progress,
  }: ForegroundRecoveryRequest) {
    const route = notificationActivationRoute(activationRoute);
    const currentRoute = parseRoute(window.location.href) ?? this.currentRoute;
    if (route && (!currentRoute || !routeEquals(currentRoute, route))) {
      progress.activatingRoute();
      if (!(await this.applyRoute(route, { activation: true }))) {
        return { retry: true };
      }
    }

    if (!isCurrent()) {
      return { stale: true };
    }
    const recoveryRoute = parseRoute(window.location.href) ?? this.currentRoute;
    const isCurrentRoute = () => {
      const current = parseRoute(window.location.href) ?? this.currentRoute;
      return Boolean(
        current && recoveryRoute && routeEquals(current, recoveryRoute),
      );
    };
    const recovery = await this.taskWorkspace.recoverForeground({
      isCurrent,
      isCurrentRoute,
      initialActivation,
      progress,
    });

    // Caffold answering again may mean an update just ended, so a window left
    // open learns how. Asking only after recovery succeeded keeps a server that
    // is still down from showing as a failed check, and recovery never waits.
    if (
      !initialActivation &&
      !recovery?.stale &&
      !recovery?.retry &&
      isCurrentRoute() &&
      !(recoveryRoute?.kind === "settings" && recoveryRoute.section === "about")
    ) {
      // About already requested its status when Settings reactivated it.
      void this.refreshCaffoldUpdate();
    }
    return recovery;
  }

  private applyForegroundRecoverySnapshot(
    snapshot: ForegroundRecoverySnapshot | null,
  ) {
    this.foregroundRecoverySnapshot =
      snapshot ?? this.foregroundRecoveryLifecycle?.snapshot() ?? null;
    this.draw();
  }

  private applyPwaUpdateStatus(status: Partial<PwaUpdateStatus> | null) {
    const state = status?.state;
    this.pwaUpdateStatus = {
      state:
        state === "checking" || state === "ready" || state === "settled"
          ? state
          : "checking",
      progress: status?.progress ?? null,
      preparedUpdate: {
        ready: Boolean(status?.preparedUpdate?.ready),
        buildId: status?.preparedUpdate?.buildId ?? null,
      },
      diagnostics: normalizePwaUpdateDiagnostics(status?.diagnostics),
    };

    const preparedUpdate = this.pwaUpdateStatus.preparedUpdate;
    this.taskWorkspace.setUpdateStatus(this.pwaUpdateStatus);
    this.draw();

    if (!preparedUpdate.ready) {
      this.updateDialog.value?.close();
      return;
    }
    if (!this.presentedUpdateBuildIds.has(preparedUpdate.buildId)) {
      this.presentedUpdateBuildIds.add(preparedUpdate.buildId);
      this.keyboardNavigation.cancelStoredMode("interaction-owner", {
        restoreFocus: false,
      });
      this.updateDialog.value?.open();
    }
  }

  private async applyRoute(
    route: ParsedRoute,
    { keyboardPrepared = false, activation = false, fromLink = false } = {},
  ) {
    if (!this.navigationHistory.ready) {
      return false;
    }
    if (!keyboardPrepared) {
      this.keyboardNavigation.routeWillChange();
    }

    if (window.location.pathname + window.location.search !== routeUrl(route)) {
      const { entries } = this.navigationHistory.plan({
        type: activation ? "activate-task" : "canonicalize",
        route,
      });
      if (!this.navigationHistory.apply(entries, this.historyBrowser())) {
        return false;
      }
    }

    this.currentRoute = route;
    this.setBootstrapError(null);
    await this.taskWorkspace.openRoute(route, {
      defaultCwdPath: this.initialPath || ".",
      selectedTab: this.navigationHistory.selectedTab ?? undefined,
      noteBackTarget: this.navigationHistory.noteBackTarget,
      linkNavigation:
        fromLink && routeNamesListItem(route) ? Symbol() : undefined,
    });
    if (route.kind === "settings" && route.section === "about") {
      void this.pwaUpdateLifecycle.checkForUpdate();
    }
    return true;
  }

  private draw() {
    this.requestUpdate();
    this.performUpdate();
  }

  private get taskWorkspace() {
    return this.workspace.value as CaffoldTaskWorkspace;
  }
}

function routeNamesListItem(route: ParsedRoute) {
  if (route.kind === "bots" && route.board)
    return Boolean(route.issue || route.list || route.box);
  return route.kind === "notes"
    ? Boolean(route.noteId)
    : routeTarget(route) === "review-file";
}

function seenUpdateResult() {
  try {
    return window.localStorage.getItem(SEEN_UPDATE_RESULT_KEY);
  } catch {
    return null;
  }
}

function rememberSeenUpdateResult(id: string) {
  try {
    window.localStorage.setItem(SEEN_UPDATE_RESULT_KEY, id);
  } catch {
    // A browser that cannot store it tells the same result again next time.
  }
}

function storedTabRoutes(): unknown {
  try {
    return JSON.parse(window.sessionStorage.getItem(TAB_ROUTES_KEY) ?? "null");
  } catch {
    return null;
  }
}

function storeTabRoutes(routes: ReturnType<NavigationHistory["tabRoutes"]>) {
  try {
    window.sessionStorage.setItem(TAB_ROUTES_KEY, JSON.stringify(routes));
  } catch {
    // A browser that cannot keep it reopens each tab at its start after a
    // reload.
  }
}

function normalizePwaUpdateDiagnostics(
  diagnostics: Record<string, unknown> | null | undefined,
) {
  const attempts = diagnostics?.navigationAttemptCount;
  return {
    handoffReport: diagnosticString(diagnostics?.handoffReport),
    handoffNode: diagnosticString(diagnostics?.handoffNode),
    targetBuildId: diagnosticString(diagnostics?.targetBuildId),
    controllerBuildId: diagnosticString(diagnostics?.controllerBuildId),
    activeBuildId: diagnosticString(diagnostics?.activeBuildId),
    waitingBuildId: diagnosticString(diagnostics?.waitingBuildId),
    navigationAttemptCount:
      typeof attempts === "number" &&
      Number.isInteger(attempts) &&
      attempts >= 0
        ? attempts
        : 0,
    lastNavigationAttemptBuildId: diagnosticString(
      diagnostics?.lastNavigationAttemptBuildId,
    ),
  };
}

function diagnosticString(value: unknown) {
  return typeof value === "string" && value ? value : null;
}

function notificationActivationRoute(value: unknown) {
  if (typeof value !== "string" || !value) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value, window.location.origin);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) {
    return null;
  }
  const route = parseRoute(url.href);
  if (
    !route ||
    !(
      route.taskId ||
      route.botId ||
      route.workspaceId ||
      url.pathname === "/settings/devices"
    ) ||
    routeUrl(route) !== url.pathname + url.search
  ) {
    return null;
  }
  return route;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-app-shell": CaffoldAppShell;
  }

  interface HTMLElementEventMap {
    "caffold:request-tasks-route": CustomEvent<RequestTasksRouteDetail>;
  }
}
