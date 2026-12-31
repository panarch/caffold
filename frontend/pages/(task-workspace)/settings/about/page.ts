import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type CaffoldUpdateAttempt,
  type CaffoldUpdateStatus,
  type CodexMcpDiagnostics,
  getCodexMcpDiagnostics,
  type Health,
} from "#app/api.js";
import { BUILD_INFO } from "#app/build-info.js";
import { directionalValue, displayLocale, message } from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./page.locale.js";
import "#components/loading-text.js";
import "../../components/server-mark.js";
import "../components/action-card.js";
import "../components/detail-list.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { pwaUpdateFeedback } from "#app/pages/pwa-update-feedback.js";
import type { PwaUpdateProgress } from "#app/pages/pwa-update-lifecycle.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";
import type { CaffoldSettingsActionCard } from "../components/action-card.js";
import type { SettingsDetailRow } from "../components/detail-list.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./page.css.js";

export interface CaffoldUpdateTaskRequestDetail {
  opener: HTMLButtonElement;
}

/** Asks the workspace to open the update Task dialog. */
export const CAFFOLD_UPDATE_TASK_REQUEST_EVENT =
  "caffold:caffold-update-task-request";

/** Asks the app shell to request a manual release check. */
export const CAFFOLD_UPDATE_CHECK_REQUEST_EVENT =
  "caffold:caffold-update-check-request";

// The app shell's latest answer about Caffold updates.
export interface CaffoldUpdateSnapshot {
  checking: boolean;
  status: CaffoldUpdateStatus | null;
  error: string | null;
}

interface UpdateDiagnostics {
  handoffReport: string | null;
  handoffNode: string | null;
  targetBuildId: string | null;
  controllerBuildId: string | null;
  activeBuildId: string | null;
  waitingBuildId: string | null;
  navigationAttemptCount: number;
  lastNavigationAttemptBuildId: string | null;
}

// How this window's own update stands: whether a new build is ready to load.
interface UpdateStatus {
  state: "checking" | "ready" | "settled";
  progress: PwaUpdateProgress;
  preparedUpdate: { ready: boolean; buildId: string | null };
  diagnostics: UpdateDiagnostics;
}

const CHECKING_UPDATE: CaffoldUpdateSnapshot = {
  checking: true,
  status: null,
  error: null,
};

/** What the Updates section shows, and what its one button does. */
export interface CaffoldUpdatesView {
  summary: string;
  checking: boolean;
  // Null until something has answered for it.
  version: string | null;
  latest: { text: string; url: string | null; linkLabel?: string } | null;
  lastUpdate: { text: string; state: string } | null;
  action: "reload-update" | "update-caffold" | "check-for-updates";
  actionEnabled: boolean;
}

export const ABOUT_STATUS_REFRESH_REQUEST_EVENT =
  "caffold:refresh-about-status";

@customElement("caffold-settings-about-page")
export class CaffoldSettingsAboutPage extends CaffoldElement {
  @property({ attribute: false })
  accessor health: Health | null = null;
  /** Whether a newer Caffold exists, and how the last update ended. */
  @property({ attribute: false })
  accessor caffoldUpdate: CaffoldUpdateSnapshot | null = null;
  @property({ attribute: false })
  accessor updateStatus: unknown = null;
  @state()
  private accessor copyingDiagnostics = false;
  @state()
  private accessor copyStatus: "collecting" | "copied" | "copyFailed" | null =
    null;

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    scopedStyle(busySpin, ".settings-button.is-busy > .settings-button-icon"),
    styles,
  ];

  private active = false;
  private retryTimer: number | undefined;

  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly updatesCard = new DrawnRef<CaffoldSettingsActionCard>(this);

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
  }

  activate() {
    if (this.active) return;
    this.active = true;
    this.requestUpdate();
    this.dispatchEvent(
      new CustomEvent(ABOUT_STATUS_REFRESH_REQUEST_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }

  deactivate() {
    this.active = false;
    window.clearTimeout(this.retryTimer);
  }

  // Only the display expires. The next check still goes through the server.
  protected override willUpdate() {
    window.clearTimeout(this.retryTimer);
    const retryAt = this.caffoldUpdate?.status?.releaseRetryAt;
    if (!this.active || !retryAt) return;

    const delay = Date.parse(retryAt) - Date.now();
    if (delay > 0) {
      this.retryTimer = window.setTimeout(
        () => this.requestUpdate(),
        Math.min(delay, 2_147_483_647),
      );
    }
  }

  override render() {
    const updates = this.caffoldUpdate ?? CHECKING_UPDATE;
    const updateStatus = normalizeUpdateStatus(this.updateStatus);
    const preparedUpdate = updateStatus.preparedUpdate;
    const view = caffoldUpdatesView(updates, this.health, preparedUpdate.ready);
    const built = buildDate();
    const status = buildStatus(this.health, updateStatus);

    const windowRows: SettingsDetailRow[] = [
      {
        key: "ui-build",
        label: message(copy.uIBuild),
        value: BUILD_INFO.id,
        kind: "code",
      },
      {
        key: "server-build",
        label: message(copy.serverBuild),
        value: this.health?.buildId ?? message(copy.unavailable),
        kind: "code",
      },
      {
        key: "built",
        label: message(copy.built),
        value: formatBuildDate(built),
        kind: "time",
        datetime: built.toISOString(),
      },
      {
        key: "status",
        label: message(copy.status),
        value: status.label,
        state: status.state,
      },
      ...(preparedUpdate.ready
        ? [
            {
              key: "prepared-update",
              label: message(copy.preparedUpdate),
              value: message(copy.ready),
              state: "positive",
            },
          ]
        : []),
    ];

    // A changed phrase is a new one, so its delay and animation start over.
    const summary = view.checking
      ? keyed(
          view.summary,
          html`<caffold-loading-text>${view.summary}</caffold-loading-text>`,
        )
      : view.summary;

    const feedback =
      view.action === "reload-update"
        ? pwaUpdateFeedback(updateStatus.progress)
        : null;
    const actionLabel =
      feedback?.label ??
      message(
        view.action === "update-caffold"
          ? copy.updateCaffold
          : copy.checkForUpdates,
      );
    const icon =
      feedback?.icon ??
      (view.action === "check-for-updates" ? "RefreshCw" : "CircleArrowUp");

    return html`
      <div
        ${drawn(this.scrollport)}
        ${this.surfaces.surface({
          id: "scroll",
          clipRoots: () => [this, this.scrollport.value],
        })}
        class="settings-content-scroll"
      >
        <div class="settings-content-section">
          <header class="settings-about-heading">
            <caffold-server-mark></caffold-server-mark>
            <p>${message(copy.reviewFirstWorkspaceForAgentAssistedDevelopment)}</p>
          </header>
          <section aria-label=${message(copy.updates)}>
            <caffold-settings-action-card
              ${drawn(this.updatesCard)}
              .heading=${message(copy.updates)}
              .rows=${updateRows(view)}
            >
              <p data-updates-summary role="status">${feedback?.notice ?? summary}</p>
              <button
                ${this.hints.button({
                  id: view.action,
                  label: actionLabel,
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                slot="action"
                type="button"
                class="settings-button ${feedback?.busy ? "is-busy" : ""}"
                data-emphasis=${view.action === "reload-update" ? "primary" : nothing}
                data-action=${view.action}
                aria-busy=${feedback?.busy ?? nothing}
                ?disabled=${!view.actionEnabled || feedback?.busy}
                @click=${this.updateAction}
              >${inlineIcon(icon, "", "settings-button-icon")}${actionLabel}</button>
            </caffold-settings-action-card>
          </section>
          <section aria-labelledby="settings-about-window-title">
            <h3 id="settings-about-window-title">${message(copy.window)}</h3>
            <caffold-settings-detail-list
              .rows=${windowRows}
            ></caffold-settings-detail-list>
          </section>
          <footer class="settings-about-actions">
            <span
              data-about-copy-status
              role="status"
              aria-live="polite"
            >${this.copyStatus ? message(copy[this.copyStatus]) : ""}</span>
            <button
              ${this.hints.button({
                id: "copy-diagnostics",
                label: message(copy.copyDiagnostics),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              class="settings-button"
              data-action="copy-diagnostics"
              ?disabled=${this.copyingDiagnostics}
              @click=${this.copyDiagnostics}
            >${inlineIcon("Copy", "", "settings-button-icon")}${message(copy.copyDiagnostics)}</button>
          </footer>
        </div>
      </div>
    `;
  }

  async copyDiagnostics() {
    if (this.copyingDiagnostics) {
      return;
    }

    this.copyingDiagnostics = true;
    this.copyStatus = "collecting";
    const notification = readNotificationReport();
    let codexMcpDiagnostics: CodexMcpDiagnostics;
    try {
      codexMcpDiagnostics = await getCodexMcpDiagnostics();
    } catch (error) {
      codexMcpDiagnostics = {
        available: false,
        processGeneration: null,
        appServerVersion: null,
        threads: [],
        error:
          error instanceof Error ? error.message : message(copy.requestFailed),
      };
    }

    try {
      await navigator.clipboard.writeText(
        this.diagnosticsText(codexMcpDiagnostics, await notification),
      );
      this.copyStatus = "copied";
    } catch {
      this.copyStatus = "copyFailed";
    } finally {
      this.copyingDiagnostics = false;
    }
  }

  diagnosticsText(
    codexMcpDiagnostics: CodexMcpDiagnostics | null = null,
    notification = "",
  ) {
    const updateStatus = normalizeUpdateStatus(this.updateStatus);
    const diagnostics = updateStatus.diagnostics;
    const none = message(copy.diagnosticNone);
    return [
      `Caffold ${BUILD_INFO.version}`,
      message(copy.uIBuildId, { id: directionalValue(BUILD_INFO.id, "ltr") }),
      message(copy.serverBuildBuild, {
        build: this.health?.buildId ?? message(copy.diagnosticUnavailable),
      }),
      message(copy.diagnosticBuildTime, { time: buildDate().toISOString() }),
      ...caffoldUpdateDiagnosticLines(
        this.caffoldUpdate ?? CHECKING_UPDATE,
        this.health,
      ),
      message(copy.diagnosticStatus, {
        status: buildStatus(this.health, updateStatus).label,
      }),
      message(copy.updateLifecycleState, { state: updateStatus.state }),
      message(copy.preparedUpdateState, {
        state: updateStatus.preparedUpdate.ready
          ? message(copy.diagnosticReady)
          : none,
      }),
      message(copy.updateHandoffStage, {
        stage: diagnostics.handoffNode ?? none,
      }),
      message(copy.updateTargetBuild, {
        build: diagnostics.targetBuildId ?? none,
      }),
      message(copy.serviceWorkerControllerBuild, {
        build: diagnostics.controllerBuildId ?? none,
      }),
      message(copy.serviceWorkerActiveBuild, {
        build: diagnostics.activeBuildId ?? none,
      }),
      message(copy.serviceWorkerWaitingBuild, {
        build: diagnostics.waitingBuildId ?? none,
      }),
      message(copy.updateNavigationAttemptsNavigationAttemptCount, {
        navigationAttemptCount: diagnostics.navigationAttemptCount,
      }),
      message(copy.lastUpdateNavigationTargetBuild, {
        build: diagnostics.lastNavigationAttemptBuildId ?? none,
      }),
      ...(diagnostics.handoffReport
        ? [message(copy.updateHistory), diagnostics.handoffReport]
        : []),
      ...(notification ? [message(copy.notificationReport), notification] : []),
      ...codexMcpDiagnosticLines(codexMcpDiagnostics),
    ].join("\n");
  }

  actionHintScope({
    scopeId = "settings:about",
    ...pull
  }: ActionHintPull = {}) {
    return mergeActionHintScopes(
      this.updatesCard.value?.actionHintScope({
        ...pull,
        scopeId,
        clipRoots: [
          this,
          this.scrollport.value as HTMLDivElement,
          ...(pull.clipRoots ?? []),
        ],
      }),
      this.hints.scope({ ...pull, scopeId }),
    );
  }

  scrollSurfaceScope({
    scopeId = "settings:about",
    label = message(copy.aboutCaffold),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private updateAction(event: Event) {
    const control = event.currentTarget as HTMLButtonElement;
    if (control.disabled) {
      return;
    }
    if (control.dataset.action === "reload-update") {
      this.dispatchEvent(
        new CustomEvent("caffold:update-reload", {
          bubbles: true,
          composed: true,
        }),
      );
      return;
    }
    if (control.dataset.action === "update-caffold") {
      this.dispatchEvent(
        new CustomEvent<CaffoldUpdateTaskRequestDetail>(
          CAFFOLD_UPDATE_TASK_REQUEST_EVENT,
          {
            bubbles: true,
            composed: true,
            detail: { opener: control },
          },
        ),
      );
      return;
    }
    this.dispatchEvent(
      new CustomEvent(CAFFOLD_UPDATE_CHECK_REQUEST_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }
}

/**
 * What the Updates section says, and the one action its button offers.
 * `snapshot` is the app shell's latest answer about Caffold updates; `health`
 * supplies the version before that answer. A new build ready for this window
 * comes first: the reloaded page then offers whatever is left.
 */
export function caffoldUpdatesView(
  snapshot: CaffoldUpdateSnapshot | null | undefined,
  health: Health | null = null,
  reloadReady = false,
): CaffoldUpdatesView {
  const view = releaseUpdatesView(snapshot, health);
  if (!reloadReady) {
    return view;
  }
  return {
    ...view,
    summary: message(copy.newBuildReady),
    checking: false,
    action: "reload-update",
    actionEnabled: true,
  };
}

// What the Updates section says about the server's Caffold and the newest
// release.
function releaseUpdatesView(
  snapshot: CaffoldUpdateSnapshot | null | undefined,
  health: Health | null,
): CaffoldUpdatesView {
  const status = snapshot?.status ?? null;
  if (snapshot?.checking !== false && !status) {
    return {
      summary: message(copy.checkingForUpdates),
      checking: true,
      version: health?.version ?? null,
      latest: null as { text: string; url: string | null } | null,
      lastUpdate: null as { text: string; state: string } | null,
      action: "check-for-updates",
      actionEnabled: false,
    };
  }

  const version =
    status?.version ?? health?.version ?? message(copy.unavailable);
  const lastUpdate = lastUpdateValue(status?.lastAttempt);
  if (!status) {
    return {
      summary: message(copy.caffoldCouldNotCheckForUpdatesReason, {
        reason: snapshot?.error ?? "",
      }).trim(),
      checking: false,
      version,
      latest: { text: message(copy.unavailable), url: null as string | null },
      lastUpdate,
      action: "check-for-updates",
      actionEnabled: true,
    };
  }

  const retryAt = Date.parse(status.releaseRetryAt ?? "");
  const latest = status.latestRelease
    ? {
        text: status.latestRelease.version,
        url: status.latestRelease.url as string | null,
      }
    : Number.isFinite(retryAt)
      ? {
          text: message(copy.checkOnGitHub),
          url: "https://github.com/caffold/caffold/releases/latest",
          linkLabel: message(copy.checkOnGitHub),
        }
      : { text: message(copy.unavailable), url: null as string | null };
  const view: Omit<CaffoldUpdatesView, "summary"> = {
    checking: false,
    version,
    latest,
    lastUpdate,
    action: "check-for-updates",
    actionEnabled: true,
  };

  if (snapshot?.checking) {
    // A check someone asked for keeps the last answer on show.
    return {
      ...view,
      summary: message(copy.checkingForUpdates),
      checking: true,
      actionEnabled: false,
    };
  }
  const running = status.runningAttempt;
  if (running) {
    const target = running.toVersion ?? status.latestRelease?.version;
    return {
      ...view,
      summary: target
        ? message(copy.updatingCaffoldTarget, { target })
        : message(copy.updatingCaffold),
      checking: true,
      action: "update-caffold",
      actionEnabled: false,
    };
  }
  if (!status.latestRelease && Number.isFinite(retryAt)) {
    const waiting = retryAt > Date.now();
    return {
      ...view,
      summary: waiting
        ? message(copy.releaseRateLimited, {
            time: directionalValue(retryTime(retryAt)),
          })
        : message(copy.checkAgain),
      actionEnabled: !waiting,
    };
  }
  if (!status.latestRelease) {
    return {
      ...view,
      summary: message(copy.caffoldCouldNotCheckForUpdatesReason, {
        reason: status.releaseError ?? "",
      }).trim(),
    };
  }
  if (!status.updateAvailable) {
    return { ...view, summary: message(copy.caffoldUpDate) };
  }
  if (!status.updateTask) {
    return {
      ...view,
      summary: message(copy.caffoldTextAvailableInstallItFromReleasePage, {
        text: latest.text,
      }),
    };
  }
  return {
    ...view,
    summary: message(copy.caffoldTextAvailableMenuBarAppCanAlsoUpdate, {
      text: latest.text,
    }),
    action: "update-caffold",
  };
}

function retryTime(timestamp: number) {
  // Don't suggest a minute that starts before the limit lifts.
  const date = new Date(Math.ceil(timestamp / 60_000) * 60_000);
  const sameDay = new Date().toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(displayLocale(), {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

// The Updates section's rows. The last update has one once an update ended.
function updateRows(view: CaffoldUpdatesView): SettingsDetailRow[] {
  const checking = { value: message(copy.checking), kind: "loading" } as const;

  let latest: Omit<SettingsDetailRow, "key"> = checking;
  if (view.latest?.url) {
    latest = {
      value: view.latest.text,
      kind: "link",
      href: view.latest.url,
      linkLabel:
        view.latest.linkLabel ??
        message(copy.openTextReleaseInNewTab, {
          text: view.latest.text,
        }),
    };
  } else if (view.latest) {
    latest = { value: view.latest.text };
  }

  return [
    {
      key: "version",
      label: message(copy.version),
      ...(view.version === null ? checking : { value: view.version }),
    },
    { key: "latest-release", label: message(copy.latestVersion), ...latest },
    ...(view.lastUpdate
      ? [
          {
            key: "last-update",
            label: message(copy.lastUpdate),
            value: view.lastUpdate.text,
            state: view.lastUpdate.state,
          },
        ]
      : []),
  ];
}

/** How the newest finished update ended, with when. */
export function lastUpdateValue(
  attempt: CaffoldUpdateAttempt | null | undefined,
) {
  if (!attempt) {
    return null;
  }
  const from = attempt.fromVersion;
  const outcome = (
    {
      succeeded: {
        text: message(copy.updatedToVersion, { toVersion: attempt.toVersion }),
        state: "positive",
      },
      rolledBack: {
        text: message(copy.rolledBackFromReason, {
          from,
          reason: attempt.reason,
        }),
        state: "negative",
      },
      homebrewFailed: {
        text: message(copy.homebrewCouldNotUpdate),
        state: "negative",
      },
      downloadFailed: {
        text: message(copy.couldNotDownloadUpdate),
        state: "negative",
      },
      upToDate: { text: message(copy.alreadyUpDate), state: "" },
      restoreFailed: {
        text: message(copy.couldNotRestoreFrom, { from }),
        state: "negative",
      },
      interrupted: { text: message(copy.interrupted), state: "negative" },
    } as Record<string, { text: string; state: string }>
  )[attempt.outcome];
  if (!outcome) {
    return null;
  }

  const finished = attempt.finishedAt ? new Date(attempt.finishedAt) : null;
  const when =
    finished && !Number.isNaN(finished.getTime())
      ? ` · ${new Intl.DateTimeFormat(displayLocale(), {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(finished)}`
      : "";
  return { text: `${outcome.text}${when}`, state: outcome.state };
}

function caffoldUpdateDiagnosticLines(
  snapshot: CaffoldUpdateSnapshot,
  health: Health | null,
) {
  const status = snapshot?.status ?? null;
  const attempt = status?.lastAttempt;
  return [
    message(copy.caffoldVersionVersion, {
      version:
        status?.version ??
        health?.version ??
        message(copy.diagnosticUnavailable),
    }),
    message(copy.latestReleaseRelease, {
      release:
        status?.latestRelease?.version ??
        (status?.releaseError
          ? message(copy.diagnosticReleaseError, {
              error: diagnosticLineValue(status.releaseError, ""),
            })
          : snapshot?.checking === false
            ? message(copy.diagnosticUnavailable)
            : message(copy.diagnosticChecking)),
    }),
    message(copy.lastUpdateAttempt, {
      attempt: attempt
        ? message(copy.diagnosticLastAttempt, {
            outcome: attempt.outcome,
            from: attempt.fromVersion,
            to: attempt.toVersion ?? message(copy.diagnosticUnknown),
            time: attempt.finishedAt ?? message(copy.diagnosticUnknown),
          })
        : message(copy.diagnosticNone),
    }),
  ];
}

function buildDate() {
  return new Date(Number(BUILD_INFO.number) * 1000);
}

function formatBuildDate(date: Date) {
  return new Intl.DateTimeFormat(displayLocale(), {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(date);
}

function buildStatus(health: Health | null, updateStatus: UpdateStatus) {
  if (updateStatus.state === "ready") {
    const { status } = pwaUpdateFeedback(updateStatus.progress);
    if (status) return { state: "", label: status };
    return { state: "positive", label: message(copy.updateReady) };
  }
  if (!health?.buildId) {
    return { state: "negative", label: message(copy.serverUnavailable) };
  }
  if (health.buildId !== BUILD_INFO.id) {
    if (updateStatus.state === "checking") {
      return { state: "", label: message(copy.checkingForUpdate) };
    }
    return { state: "negative", label: message(copy.reloadRequired) };
  }
  return { state: "positive", label: message(copy.current) };
}

function normalizeUpdateStatus(value: unknown): UpdateStatus {
  const status = value as {
    state?: unknown;
    progress?: unknown;
    preparedUpdate?: { ready?: unknown; buildId?: unknown };
    diagnostics?: Record<string, unknown>;
  } | null;
  const state = status?.state;
  const buildId = status?.preparedUpdate?.buildId;
  return {
    state:
      state === "checking" || state === "ready" || state === "settled"
        ? state
        : "checking",
    progress:
      status?.progress === "applying" || status?.progress === "delayed"
        ? status.progress
        : null,
    preparedUpdate: {
      ready: Boolean(status?.preparedUpdate?.ready),
      buildId: typeof buildId === "string" && buildId ? buildId : null,
    },
    diagnostics: normalizeUpdateDiagnostics(status?.diagnostics),
  };
}

function normalizeUpdateDiagnostics(
  diagnostics: Record<string, unknown> | null | undefined,
): UpdateDiagnostics {
  const count = diagnostics?.navigationAttemptCount;
  return {
    handoffReport: diagnosticValue(diagnostics?.handoffReport),
    handoffNode: diagnosticValue(diagnostics?.handoffNode),
    targetBuildId: diagnosticValue(diagnostics?.targetBuildId),
    controllerBuildId: diagnosticValue(diagnostics?.controllerBuildId),
    activeBuildId: diagnosticValue(diagnostics?.activeBuildId),
    waitingBuildId: diagnosticValue(diagnostics?.waitingBuildId),
    navigationAttemptCount:
      Number.isInteger(count) && (count as number) >= 0 ? (count as number) : 0,
    lastNavigationAttemptBuildId: diagnosticValue(
      diagnostics?.lastNavigationAttemptBuildId,
    ),
  };
}

function diagnosticValue(value: unknown) {
  return typeof value === "string" && value ? value : null;
}

// Read the worker's single exceptional click only on explicit copy.
async function readNotificationReport() {
  let timer: number | undefined;
  try {
    return await Promise.race([
      globalThis.caches
        .match("/.caffold/notification-open", {
          cacheName: "caffold-notification-diagnostics",
        })
        .then((response) => response?.text() ?? ""),
      new Promise<string>((resolve) => {
        timer = window.setTimeout(() => resolve(""), 500);
      }),
    ]);
  } catch {
    return "";
  } finally {
    window.clearTimeout(timer);
  }
}

function codexMcpDiagnosticLines(diagnostics: CodexMcpDiagnostics | null) {
  const generation = diagnostics?.processGeneration;
  const lines = [
    message(copy.codexAppServerVersion, {
      version: diagnosticLineValue(
        diagnostics?.appServerVersion,
        message(copy.diagnosticUnavailable),
      ),
    }),
    message(copy.codexRuntimeGenerationGeneration, {
      generation:
        Number.isSafeInteger(generation) && (generation as number) >= 0
          ? generation
          : message(copy.diagnosticUnavailable),
    }),
  ];
  if (!diagnostics?.available) {
    lines.push(
      message(copy.codexMCPDiagnosticsUnavailableReason, {
        reason: diagnosticErrorSuffix(diagnostics?.error),
      }),
    );
    return lines;
  }

  const threads = Array.isArray(diagnostics.threads) ? diagnostics.threads : [];
  lines.push(message(copy.codexMCPDiagnosticsAvailable));
  lines.push(
    message(copy.codexMCPLoadedManagedThreadsLength, {
      length: threads.length,
    }),
  );
  for (const thread of threads) {
    const threadId = diagnosticQuotedValue(thread?.threadId);
    if (!thread?.available) {
      lines.push(
        message(copy.codexMCPThreadThreadIdUnavailableReason, {
          threadId: directionalValue(threadId, "ltr"),
          reason: diagnosticErrorSuffix(thread?.error),
        }),
      );
      continue;
    }
    const servers = Array.isArray(thread.servers) ? thread.servers : [];
    if (servers.length === 0) {
      lines.push(
        message(copy.codexMCPThreadThreadIdNoServersReported, {
          threadId: directionalValue(threadId, "ltr"),
        }),
      );
      continue;
    }
    for (const server of servers) {
      lines.push(
        message(copy.diagnosticMcpServer, {
          thread: threadId,
          server: diagnosticQuotedValue(server?.name),
          runtime: String(knownMcpRuntimeStatus(server?.runtimeStatus)),
          auth: String(knownMcpAuthStatus(server?.authStatus)),
        }),
      );
    }
  }
  return lines;
}

function knownMcpRuntimeStatus(value: unknown) {
  return [
    "notStarted",
    "starting",
    "connected",
    "authenticationRequired",
    "failed",
    "cancelled",
    "disabled",
    "unknown",
  ].includes(`${value}`)
    ? value
    : message(copy.diagnosticUnavailable);
}

function knownMcpAuthStatus(value: unknown) {
  return [
    "unknown",
    "unsupported",
    "notLoggedIn",
    "bearerToken",
    "oAuth",
  ].includes(`${value}`)
    ? value
    : message(copy.diagnosticUnknown);
}

function diagnosticErrorSuffix(error: unknown) {
  return typeof error === "string" && error
    ? ` (${JSON.stringify(error)})`
    : "";
}

function diagnosticQuotedValue(value: unknown) {
  return JSON.stringify(
    typeof value === "string" && value
      ? value
      : message(copy.diagnosticUnknown),
  );
}

function diagnosticLineValue(value: unknown, fallback: string) {
  return typeof value === "string" && value
    ? value
        .replaceAll("\\", "\\\\")
        .replaceAll("\r", "\\r")
        .replaceAll("\n", "\\n")
    : fallback;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-about-page": CaffoldSettingsAboutPage;
  }

  interface HTMLElementEventMap {
    [CAFFOLD_UPDATE_TASK_REQUEST_EVENT]: CustomEvent<CaffoldUpdateTaskRequestDetail>;
  }
}
