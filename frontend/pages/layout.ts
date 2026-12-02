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
import {
  KeyboardContexts,
  KeyboardNavigationController,
  mergeKeyboardNavigationContexts,
} from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import "#app/keyboard-navigation/components/shortcut-dialog.js";
import type { CaffoldKeyboardShortcutDialog } from "#app/keyboard-navigation/components/shortcut-dialog.js";
import {
  isWorkspaceList,
  type ParsedRoute,
  parseRoute,
  routeEquals,
  routeSamePlace,
  routeUrl,
} from "#app/navigation-routes.js";
import { CAFFOLD_ORIGIN_REACHABLE_EVENT } from "#app/origin-reachability.js";
import { applyServerIdentity } from "#app/server-identity.js";
import { getSettings } from "#app/settings.js";
import { containsAcrossShadowRoots } from "#app/shadow-roots.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import "./(task-workspace)/layout.js";
import type { CaffoldTaskWorkspace } from "./(task-workspace)/layout.js";
import { LIVE_CONNECTION_REPORT_EVENT } from "./(task-workspace)/live-updates.js";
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
  type HistoryEntry,
  NAVIGATION_HISTORY_ACTION,
  NavigationHistory,
  type NavigationSource,
} from "./navigation-history.js";
import { PwaUpdateLifecycle } from "./pwa-update-lifecycle.js";

import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./layout.css.js";

export interface RequestTasksRouteDetail {
  route: ParsedRoute;
  correction?: boolean;
  switchedTask?: boolean;
}

export interface RequestWorkspaceRouteDetail {
  route: ParsedRoute;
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
    scopedStyle(
      busySpin,
      ".app-foreground-recovery > .app-foreground-recovery-spinner",
    ),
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
  // Awaiting a parent on the preceding entry, or a workspace list on the
  // first entry of this visit. Only the settled destination is presented.
  private rewindingTo: { route: ParsedRoute; then: HistoryEntry[] } | null =
    null;
  private writingEntryChain = false;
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
    preparedUpdate: { ready: false, buildId: null },
    diagnostics: normalizePwaUpdateDiagnostics(null),
  };
  private readonly iconsReady = () => this.requestUpdate();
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
    window.addEventListener("caffold:icons-ready", this.iconsReady);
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
      openTaskSwitcher: () => this.taskWorkspace.openTaskSwitcher(),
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
    this.adoptInitialEntry(initialRoute);
    this.installNavigationHandlers();

    if (initialRoute) {
      this.keyboardNavigation.routeWillChange();
      this.currentRoute = initialRoute;
      this.taskWorkspace.prepareRoute(initialRoute, {
        defaultCwdPath: this.initialPath,
      });
    }

    this.addEventListener("caffold:open-tasks", () => {
      this.navigateToRoute({ kind: "tasks" });
    });
    this.addEventListener("caffold:open-settings", (event) => {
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
        source: request?.switchedTask ? "task-switcher" : undefined,
      });
    });
    this.addEventListener("caffold:request-settings-route", (event) => {
      this.navigateToRoute(event.detail?.route);
    });
    this.addEventListener("caffold:request-workspace-route", (event) => {
      this.navigateToRoute(event.detail?.route);
    });
    this.addEventListener("caffold:request-workspace-tab", (event) => {
      const request = event.detail;
      this.navigateToRoute(
        this.navigationHistory.routeForTab(
          request?.tab,
          request?.fallbackRoute,
        ),
        { source: "workspace-tab" },
      );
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
    void warmIcons();
    void this.bootstrap();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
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
    options: { correction?: boolean; source?: NavigationSource } = {},
  ) {
    if (!route || this.rewindingTo) {
      return false;
    }

    const entries =
      options.correction && !isWorkspaceList(route)
        ? this.navigationHistory.resolveCorrection(route)
        : this.navigationHistory.resolve(
            this.currentRoute,
            route,
            options.source,
          );
    this.keyboardNavigation.routeWillChange();

    if (this.commitRouteEntries(entries)) {
      void this.applyRoute(route, { keyboardPrepared: true });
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
      <main class="app-main" aria-label="Workspace">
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
          <h1>Caffold is unavailable</h1>
          <p data-bootstrap-error-message>${error?.message ?? ""}</p>
          <button
            ${this.hints.button({
              id: "app:bootstrap:retry",
              label: "Retry",
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              owner: () => this.bootstrapErrorPanel.value,
              clipRoots: () => [this.bootstrapErrorPanel.value],
            })}
            type="button"
            data-action="retry-bootstrap"
            @click=${this.retryBootstrap}
          >Retry</button>
        </section>
      </main>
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
          "Connection issue",
          "app-foreground-recovery-icon-svg",
        )}</span>
        <span data-foreground-recovery-message>${
          offline
            ? "No network connection. Waiting to reconnect..."
            : unavailable
              ? "Caffold server unavailable."
              : "Reconnecting to Caffold server..."
        }</span>
        <button
          ${this.hints.button({
            id: "app:foreground-recovery:retry",
            label: "Retry",
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            owner: () => this.foregroundRecoveryNotice.value,
            clipRoots: () => [this.foregroundRecoveryNotice.value],
          })}
          type="button"
          data-action="retry-foreground-recovery"
          ?hidden=${!unavailable}
          @click=${this.retryForegroundRecovery}
        >Retry</button>
      </section>
      <caffold-update-dialog
        ${drawn(this.updateDialog)}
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
   * Has the server ask GitHub now, for About's Check for Updates. The last
   * answer stays on show while the check runs.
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
        error: error instanceof Error ? error.message : "Request failed.",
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
    window.addEventListener("popstate", () => this.arriveAtHistoryEntry());
    const navigation = window.navigation;
    if (navigation?.addEventListener) {
      navigation.addEventListener("navigate", (navigate) => {
        const event = navigate as NavigateEvent;
        if (this.writingEntryChain) {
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
        if (
          event.navigationType === "push" &&
          event.cancelable &&
          isWorkspaceList(route)
        ) {
          event.preventDefault();
          this.navigateToRoute(route);
          return;
        }
        // Keep the current document when the browser commits this navigation.
        event.intercept({});
      });
      navigation.addEventListener("currententrychange", (event) => {
        if ("navigationType" in event && event.navigationType === "traverse") {
          return;
        }
        this.arriveAtHistoryEntry();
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
    if (isWorkspaceList(route)) {
      this.navigateToRoute(route);
    } else if (!this.rewindingTo) {
      this.writeEntryChain(
        this.navigationHistory.resolveFollowedLink(
          this.currentRoute,
          route,
          false,
        ),
      );
      void this.applyRoute(route);
    }
  }

  // A traversal finishes on the browser's arrival event. All other writes
  // finish synchronously, including a rewind already at the retained start.
  private commitRouteEntries(entries: HistoryEntry[]) {
    const [first, ...then] = entries;
    if (first.action !== NAVIGATION_HISTORY_ACTION.TRAVERSE || !first.route) {
      if (first.action !== NAVIGATION_HISTORY_ACTION.NONE) {
        this.writeEntryChain(entries);
      }
      return true;
    }
    const depth = this.navigationHistory.record().depth;
    const available =
      window.navigation?.currentEntry?.index ??
      Math.min(
        window.history.length - 1,
        depth === undefined ? Infinity : depth - this.firstRetainedDepth,
      );
    const distance = Math.min(first.steps ?? 1, available);
    if (distance <= 0) {
      this.writeEntryChain([
        {
          route: first.route,
          action: NAVIGATION_HISTORY_ACTION.REPLACE,
          beneath: null,
        },
        ...then,
      ]);
      return true;
    }
    this.rewindingTo = { route: first.route, then };
    window.history.go(-distance);
    return false;
  }

  private arriveAtHistoryEntry() {
    if (this.writingEntryChain) {
      return;
    }
    const route = parseRoute(window.location.href);
    if (!route) {
      return;
    }
    const asked = this.rewindingTo;
    this.rewindingTo = null;
    let destination = route;
    if (asked && isWorkspaceList(asked.route)) {
      this.navigationHistory.restore(this.readEntryRecord(), null);
      if (
        !this.commitRouteEntries([
          this.navigationHistory.workspaceListEntry(asked.route),
          ...asked.then,
        ])
      ) {
        return;
      }
      destination = asked.then.at(-1)?.route ?? asked.route;
    } else {
      this.adoptReachedEntry(route);
      if (isWorkspaceList(route) && !this.restoreWorkspaceList(route)) {
        return;
      }
      if (asked && routeSamePlace(asked.route, route)) {
        destination = asked.route;
      }
    }
    if (!this.currentRoute || !routeEquals(this.currentRoute, destination)) {
      void this.applyRoute(destination);
    }
  }

  // An existing list can be above older details in a restored visit or a
  // notification's parent chain. A list already at the start needs no write.
  private restoreWorkspaceList(route: ParsedRoute) {
    const entry = this.navigationHistory.workspaceListEntry(route);
    return (
      entry.action !== NAVIGATION_HISTORY_ACTION.TRAVERSE ||
      this.commitRouteEntries([entry])
    );
  }

  // The entry the browser reaches records the route under it, so arriving
  // through Back, Forward, or a reload restores that instead of the shell
  // deciding what the entry should have meant, and its screen becomes the last
  // one its tab showed. An entry the browser created itself, following a
  // native link, arrives without that record and is given one here: the entry
  // is committed by now, which it is not yet while the navigation is being
  // intercepted.
  private adoptReachedEntry(route: ParsedRoute | null) {
    const record = this.readEntryRecord();
    if (record) {
      this.navigationHistory.restore(record, route);
      storeTabRoutes(this.navigationHistory.tabRoutes());
      return;
    }

    if (!route) {
      return;
    }

    this.writeEntryChain(
      this.navigationHistory.resolveFollowedLink(this.currentRoute, route),
    );
  }

  // A reload or a Back lands on an entry this shell wrote, so its record is
  // restored. A route the browser reached from outside has no record and no
  // entries under it, so the screens it sits under are written in beneath it;
  // otherwise the system Back leaves the application from a screen that
  // plainly has a parent.
  private adoptInitialEntry(route: ParsedRoute | null) {
    const record = this.readEntryRecord();
    if (record) {
      this.navigationHistory.restore(record, route);
      storeTabRoutes(this.navigationHistory.tabRoutes());
      if (route && isWorkspaceList(route)) {
        this.restoreWorkspaceList(route);
      }
      return;
    }

    if (!route) {
      return;
    }

    this.writeEntryChain(
      this.navigationHistory.resolveEntry(null, route, true),
    );
  }

  // Writing one entry reports an arrival at it, and a chain is written in one
  // synchronous run, so the listeners are held off until it is complete rather
  // than reading the shell's own scaffolding as a person navigating.
  private writeEntryChain(entries: HistoryEntry[]) {
    this.writingEntryChain = true;
    try {
      for (const entry of entries) {
        this.navigationHistory.commit(entry, this.firstRetainedDepth);
        this.writeHistoryEntry(entry);
      }
    } finally {
      this.writingEntryChain = false;
    }
    storeTabRoutes(this.navigationHistory.tabRoutes());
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
  private writeHistoryEntry({ route, action, browserPushed }: HistoryEntry) {
    const url = routeUrl(route);
    const record = this.navigationHistory.record();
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
        await this.applyRoute(route);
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
      await this.applyRoute(route, { activation: true });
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
    { keyboardPrepared = false, activation = false } = {},
  ) {
    if (!keyboardPrepared) {
      this.keyboardNavigation.routeWillChange();
    }
    const previousRoute = this.currentRoute;
    this.currentRoute = route;
    if (window.location.pathname + window.location.search !== routeUrl(route)) {
      this.writeEntryChain(
        activation
          ? this.navigationHistory.resolveEntry(previousRoute, route, false)
          : this.navigationHistory.resolveCorrection(route),
      );
    }
    this.setBootstrapError(null);
    await this.taskWorkspace.openRoute(route, {
      defaultCwdPath: this.initialPath || ".",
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

function storeTabRoutes(routes: Record<string, string | null>) {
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
  if (!route?.threadId || routeUrl(route) !== url.pathname + url.search) {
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
    "caffold:request-workspace-route": CustomEvent<RequestWorkspaceRouteDetail>;
  }
}
