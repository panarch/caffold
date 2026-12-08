import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type CodexRateWindow,
  type CodexReadiness,
  type CodexResetCredit,
  type CodexStatus,
  type CodexUpdates,
  getCodexUpdates,
} from "#app/api.js";
import {
  messageParts,
  pluralRules,
  message as translate,
} from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./page.locale.js";
import "#components/loading-text.js";
import {
  CODEX_RESET_CREDIT_REQUEST_EVENT,
  CODEX_RUNTIME_RESTART_REQUEST_EVENT,
  CODEX_RUNTIME_UPDATE_REQUEST_EVENT,
  CODEX_STATUS_REFRESH_REQUEST_EVENT,
  type CodexStatusSnapshot,
  codexRateWindows,
  codexResetCredits,
  codexRuntimeRestartAvailable,
  codexRuntimeUpdateAvailable,
  formatCodexAccount,
  formatCodexPlan,
  formatCodexReadiness,
  formatRateReset,
  formatRateWindowLabel,
  formatResetCredits,
  formatUsedPercent,
  resetCreditExpiry,
} from "../../codex-status.js";
import "../components/alert.js";
import "../components/detail-list.js";
import type { SettingsDetailRow } from "../components/detail-list.js";
import "../components/refresh-button.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import type { CaffoldSettingsRefreshButton } from "../components/refresh-button.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./page.css.js";

export interface RequestCodexResetCreditDetail {
  creditId: string | null;
  retry: boolean;
}

const CODEX_INSTALL_COMMAND =
  "curl -fsSL https://chatgpt.com/codex/install.sh | sh";
const CODEX_SERVICE_STATUS_URL = "https://status.openai.com";
const CODEX_SETUP_GUIDE = "https://learn.chatgpt.com/docs/cli";
const CONNECTION_PRESENTATION = Object.freeze({
  pending: Object.freeze({
    get label() {
      return translate(copy.checking);
    },
    state: "",
  }),
  available: Object.freeze({
    get label() {
      return translate(copy.connected);
    },
    state: "positive",
  }),
  unavailable: Object.freeze({
    get label() {
      return translate(copy.unavailable);
    },
    state: "negative",
  }),
});
const AUTOMATIC_UPDATES_LABEL: Readonly<Record<string, string>> = Object.freeze(
  {
    get enabled() {
      return translate(copy.on);
    },
    get disabled() {
      return translate(copy.off);
    },
  },
);

// What the workspace reports about a runtime restart or update, and about a
// reset credit request.
export interface RuntimeRequestState {
  state?: string;
  message?: string;
}

export interface ResetCreditState {
  state: string;
  message: string;
  retryPending: boolean;
  creditId?: string | null;
}

const IDLE_RESET_CREDIT: ResetCreditState = {
  state: "idle",
  message: "",
  retryPending: false,
};

@customElement("caffold-settings-codex-page")
export class CaffoldSettingsCodexPage extends CaffoldElement {
  @property({ attribute: false })
  accessor snapshot: CodexStatusSnapshot | null = null;
  @property({ attribute: false })
  accessor runtimeAction = "idle";
  @property({ attribute: false })
  accessor resetCreditState: ResetCreditState | null = null;
  @state()
  private accessor restartReport: RuntimeRequestState | null = null;
  private get restartState() {
    return this.restartReport?.state ?? "idle";
  }
  @state()
  private accessor updateReport: RuntimeRequestState | null = null;
  private get updateState() {
    return this.updateReport?.state ?? "idle";
  }
  @state()
  private accessor updates: CodexUpdates | null = null;
  @state()
  private accessor updatesState: "idle" | "loading" | "loaded" | "unavailable" =
    "idle";
  @state()
  private accessor updatesProblem = "";
  @state()
  private accessor copyState: "idle" | "copied" | "failed" = "idle";

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

  private readonly iconsReady = () => this.requestUpdate();

  private active = false;
  private updatesOperation = 0;
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly refreshButton = new DrawnRef<CaffoldSettingsRefreshButton>(
    this,
  );

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
    this.deactivate();
  }

  activate() {
    if (this.active) return;
    this.active = true;
    this.refreshStatus();
    void this.reconcileUpdates();
  }

  deactivate() {
    if (!this.active) return;
    this.active = false;
    this.updatesOperation += 1;
  }

  private refreshStatus() {
    if (!this.active || document.visibilityState === "hidden") return;
    this.dispatchEvent(
      new CustomEvent(CODEX_STATUS_REFRESH_REQUEST_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }

  setRestartState(value: RuntimeRequestState | null | undefined) {
    const before = this.restartState;
    this.restartReport = value ?? null;
    if (settled(before, this.restartState)) {
      // The report still names the runtime that was just replaced.
      void this.reconcileUpdates();
    }
  }

  setUpdateState(value: RuntimeRequestState | null | undefined) {
    const before = this.updateState;
    this.updateReport = value ?? null;
    if (settled(before, this.updateState)) {
      void this.reconcileUpdates();
    }
  }

  /**
   * Reads the update report while the page is shown. The newest release is
   * checked only here, never in the background.
   */
  async reconcileUpdates() {
    if (!this.active || document.visibilityState === "hidden") {
      return;
    }
    const operation = ++this.updatesOperation;
    this.updatesState = "loading";
    try {
      const updates = await getCodexUpdates();
      if (operation !== this.updatesOperation) return;
      this.updates = updates;
      this.updatesState = "loaded";
    } catch (error) {
      if (operation !== this.updatesOperation) return;
      this.updates = null;
      this.updatesState = "unavailable";
      this.updatesProblem = error instanceof Error ? error.message : `${error}`;
    }
  }

  // A new report puts the install command's Copy back to its label.
  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("snapshot")) {
      this.copyState = "idle";
    }
  }

  override render() {
    const snapshot = this.snapshot;
    const status = snapshot?.status;
    const readiness = status?.readiness;
    const runtimeBusy = this.runtimeAction !== "idle";
    const restartRequired = readiness?.state === "restartRequired";
    const restarting = ["restarting", "refreshing"].includes(this.restartState);
    const readinessLabel = formatCodexReadiness(snapshot);
    const runtimeSummary = restartRequired
      ? translate(copy.runningOlderVersion, {
          installed:
            readiness.managedExecutable?.version ??
            translate(copy.targetVersion),
          running:
            readiness.runningAppServerVersion ?? translate(copy.anotherVersion),
        })
      : readiness?.state === "ready"
        ? translate(copy.theSharedCodexRuntimeIsReadyYouCan)
        : translate(
            copy.caffoldEnablesExplicitRuntimeRestartOnlyWhenBackendReports,
          );
    const restartLabel =
      this.restartState === "refreshing"
        ? translate(copy.checking)
        : restarting
          ? translate(copy.restarting)
          : translate(copy.restartRuntime);
    const restartDisabled =
      snapshot?.phase !== "loaded" ||
      !codexRuntimeRestartAvailable(status) ||
      runtimeBusy;
    const reason = readiness?.reasonCode ?? "unknown";
    const diagnostic = readiness?.diagnosticMessage ?? "";
    const loadError = snapshot?.phase === "failed" ? snapshot.error : "";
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
          <header>
            <div>
              <p>${translate(copy.connectionAccountPlanAndLocalAppServerUsage)}</p>
              <a
                ${this.hints.link({
                  id: "service-status",
                  action: ACTION_HINT_ACTION.LINK_OPEN,
                })}
                class="settings-service-status"
                href=${CODEX_SERVICE_STATUS_URL}
                target="_blank"
                rel="noreferrer"
              >${translate(copy.serviceStatus)}</a>
            </div>
            <caffold-settings-refresh-button
              ${drawn(this.refreshButton)}
              .refreshing=${snapshot?.phase === "checking"}
              .disabled=${runtimeBusy}
              @caffold:settings-refresh-intent=${this.refresh}
            ></caffold-settings-refresh-button>
          </header>
          <caffold-settings-alert
            class="settings-status-message"
            ?hidden=${!loadError}
          >${loadError}</caffold-settings-alert>
          ${this.repairSurface(readiness, readinessLabel)}
          <section aria-labelledby="settings-codex-usage-title">
            <h3 id="settings-codex-usage-title">${translate(copy.usage)}</h3>
            <caffold-settings-detail-list
              data-codex-usage
              .rows=${usageWindowRows(status)}
            ></caffold-settings-detail-list>
            ${this.resetCredits(runtimeBusy)}
          </section>
          <section aria-labelledby="settings-codex-agent-title">
            <h3 id="settings-codex-agent-title">${translate(copy.agent)}</h3>
            <caffold-settings-detail-list
              data-codex-detail
              .rows=${agentRows(snapshot, readinessLabel)}
            ></caffold-settings-detail-list>
          </section>
          <section
            class="settings-runtime-control"
            aria-labelledby="settings-codex-runtime-title"
            data-restart-emphasis=${restartRequired ? "attention" : "neutral"}
          >
            <div>
              <h3 id="settings-codex-runtime-title">${translate(copy.runtime)}</h3>
              <p data-runtime-summary>${runtimeSummary}</p>
            </div>
            <button
              ${this.hints.button({
                id: "restart-runtime",
                label: restartLabel,
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              class="settings-button"
              ?data-emphasis=${restartRequired}
              data-action="open-codex-restart"
              ?disabled=${restartDisabled}
              @click=${this.openRestart}
            >${inlineIcon("RotateCw", "", "settings-button-icon")}${restartLabel}</button>
          </section>
          ${
            this.restartState === "failed"
              ? html`<caffold-settings-alert
                class="settings-runtime-message"
                data-restart-message
                ?hidden=${!this.restartReport?.message}
              >${this.restartReport?.message}</caffold-settings-alert>`
              : html`<p
                class="settings-runtime-message"
                data-restart-message
                role="status"
                ?hidden=${!this.restartReport?.message}
              >${this.restartReport?.message}</p>`
          }
          ${this.updatesSection(status, runtimeBusy)}
          ${
            this.updateState === "failed"
              ? html`<caffold-settings-alert
                class="settings-runtime-message"
                data-update-message
                ?hidden=${!this.updateReport?.message}
              >${this.updateReport?.message}</caffold-settings-alert>`
              : html`<p
                class="settings-runtime-message"
                data-update-message
                role="status"
                ?hidden=${!this.updateReport?.message}
              >${this.updateReport?.message}</p>`
          }
          <section aria-labelledby="settings-codex-cli-title">
            <h3 id="settings-codex-cli-title">${translate(copy.cLIAndDiagnostics)}</h3>
            <p class="settings-codex-reference-description">${translate(copy.cLIConnectsAndManagesAppServerVersionCanDiffer)}</p>
            <caffold-settings-detail-list
              data-codex-cli
              .rows=${cliRows(snapshot)}
            ></caffold-settings-detail-list>
          </section>
          <section
            class="settings-codex-diagnostic"
            aria-labelledby="settings-codex-diagnostic-title"
            ?hidden=${!diagnostic}
          >
            <h3 id="settings-codex-diagnostic-title">${translate(copy.diagnostic)}</h3>
            <dl>
              <div>
                <dt>${translate(copy.reasonCode)}</dt>
                <dd data-diagnostic-reason>${reason}</dd>
              </div>
              <div>
                <dt>${translate(copy.detail)}</dt>
                <dd data-diagnostic-detail>${diagnostic}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
    `;
  }

  actionHintScope({
    scopeId = "settings:codex",
    ...pull
  }: ActionHintPull = {}) {
    const own = this.hints.scope({ ...pull, scopeId });
    return mergeActionHintScopes(
      own,
      this.refreshButton.value?.actionHintScope({
        scopeId,
        clipRoots: [
          this,
          this.scrollport.value as HTMLDivElement,
          ...(pull.clipRoots ?? []),
        ],
      }),
    );
  }

  scrollSurfaceScope({
    scopeId = "settings:codex",
    label = translate(copy.codexSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private repairSurface(
    readiness: CodexReadiness | null | undefined,
    readinessLabel: string,
  ) {
    const visible = Boolean(readiness && readiness.state !== "ready");
    const state = readiness?.state ?? "";
    const install = [
      "missing",
      "unsupportedInstall",
      "updateRequired",
    ].includes(state);
    const signIn = state === "signInRequired";
    const copyLabel =
      this.copyState === "copied"
        ? translate(copy.copied)
        : this.copyState === "failed"
          ? translate(copy.copyFailed)
          : translate(copy.copyCommand);
    return html`
      <section
        class="settings-codex-repair"
        aria-labelledby="settings-codex-repair-title"
        ?hidden=${!visible}
      >
        <div>
          <h3 id="settings-codex-repair-title">${readinessLabel}</h3>
          <p data-repair-description>${repairDescription(readiness)}</p>
        </div>
        <div class="settings-codex-command" ?hidden=${!install}>
          <strong>${translate(copy.requiredOfficialInstallOrUpdateCommand)}</strong>
          <code>${CODEX_INSTALL_COMMAND}</code>
          <button
            ${this.hints.button({
              id: "copy-install-command",
              label: copyLabel,
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            })}
            type="button"
            class="settings-button"
            data-action="copy-codex-install"
            @click=${this.copyInstallCommand}
          >${inlineIcon("Copy", "", "settings-button-icon")}${copyLabel}</button>
        </div>
        <p class="settings-codex-sign-in" ?hidden=${!signIn}>
          <code>codex</code>
        </p>
        <a
          ${this.hints.link({
            id: "official-guide",
            action: ACTION_HINT_ACTION.LINK_OPEN,
          })}
          href=${CODEX_SETUP_GUIDE}
          target="_blank"
          rel="noreferrer"
          ?hidden=${!(install || signIn)}
        >${translate(copy.officialCodexCLIGuide)}</a>
      </section>
    `;
  }

  private resetCredits(runtimeBusy: boolean) {
    const snapshot = this.snapshot;
    const status = snapshot?.status;
    const action = this.resetCreditState ?? IDLE_RESET_CREDIT;
    const failed = snapshot?.phase === "failed";
    const checking = snapshot?.phase === "checking" && !status;
    const credits = failed ? null : codexResetCredits(status);
    const busy = ["submitting", "refreshing"].includes(action.state);
    const enabled =
      snapshot?.phase === "loaded" &&
      status?.readiness?.state === "ready" &&
      status?.account?.accountType === "chatgpt" &&
      !runtimeBusy &&
      !busy &&
      !action.retryPending;
    const rows = credits?.credits ?? [];
    const unlisted = Math.max(
      0,
      (credits?.availableCount ?? 0) -
        rows.filter(
          (credit) => typeof credit.id === "string" && credit.id.trim(),
        ).length,
    );
    const note = failed
      ? translate(copy.couldNotRefreshResetCreditsTryRefresh)
      : checking
        ? ""
        : !credits
          ? translate(copy.codexDidNotReportResetCreditAvailability)
          : credits.availableCount === 0
            ? translate(copy.noResetCreditsAvailable)
            : unlisted > 0
              ? translate(
                  pluralRules().select(unlisted) === "one"
                    ? copy.unlistedCredit
                    : copy.unlistedCredits,
                  { count: unlisted },
                )
              : "";
    const retryDisabled =
      busy ||
      runtimeBusy ||
      status?.readiness?.state !== "ready" ||
      status?.account?.accountType !== "chatgpt";
    const count = checking
      ? "—"
      : failed
        ? translate(copy.unavailable)
        : formatResetCredits(status);
    return html`
      <section
        class="settings-codex-reset-credits"
        aria-labelledby="settings-codex-reset-title"
      >
        <div class="settings-codex-reset-heading">
          <h4 id="settings-codex-reset-title">${translate(copy.resetCredits)}</h4>
          <span data-reset-credit-count>${count}</span>
        </div>
        <div data-reset-credit-list>${repeat(
          rows,
          (credit, index) => creditKey(credit) || `index:${index}`,
          (credit) => this.resetCreditCard(credit, enabled),
        )}</div>
        <p data-reset-credit-note ?data-failed=${failed} ?hidden=${!note}>${note}</p>
        <button
          ${this.hints.button({
            id: "reset-credit:auto",
            label: translate(copy.letCodexChooseReset),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="settings-button"
          data-action="use-reset-credit"
          data-reset-credit-generic
          ?hidden=${!credits || unlisted === 0 || action.retryPending}
          ?disabled=${!enabled}
          @click=${this.useResetCredit}
        >${inlineIcon("TimerReset", "", "settings-button-icon")}${translate(copy.letCodexChooseReset)}</button>
        <button
          ${this.hints.button({
            id: "reset-credit:retry",
            label: translate(copy.retryPreviousResetRequest),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="settings-button"
          data-action="use-reset-credit"
          data-reset-credit-retry
          data-retry="true"
          data-credit-id=${action.creditId || nothing}
          ?hidden=${!action.retryPending}
          ?disabled=${retryDisabled}
          @click=${this.useResetCredit}
        >${inlineIcon("RefreshCw", "", "settings-button-icon")}${translate(copy.retryPreviousResetRequest)}</button>
        ${
          action.state === "failed"
            ? html`<caffold-settings-alert
              class="settings-runtime-message"
              data-reset-credit-message
              ?hidden=${!action.message}
            >${action.message || ""}</caffold-settings-alert>`
            : html`<p
              class="settings-runtime-message"
              data-reset-credit-message
              role="status"
              ?hidden=${!action.message}
            >${action.message || ""}</p>`
        }
      </section>
    `;
  }

  private resetCreditCard(credit: CodexResetCredit, enabled: boolean) {
    const creditId = creditKey(credit);
    const when = resetCreditExpiry(credit.expiresAt);
    const expiry = when
      ? html`<time datetime=${when.datetime}>${when.label}</time>`
      : translate(copy.notProvidedByCodex);
    return html`<article class="settings-codex-reset-credit"><div><h5>${
      credit.title || translate(copy.rateLimitReset)
    }</h5><p>${messageParts(copy.expiresExpiry, { expiry })}</p></div><button
      ${this.hints.button({
        id: `reset-credit:credit:${creditId}`,
        label: translate(copy.useReset),
        action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
      })}
      type="button"
      class="settings-button"
      data-action="use-reset-credit"
      data-credit-id=${creditId || nothing}
      ?disabled=${!enabled || !creditId}
      @click=${this.useResetCredit}
    >${inlineIcon("TimerReset", "", "settings-button-icon")}${translate(copy.useReset)}</button></article>`;
  }

  private updatesSection(
    status: CodexStatus | null | undefined,
    runtimeBusy: boolean,
  ) {
    const report = this.updates;
    const unavailable = this.updatesState === "unavailable";
    const availability = unavailable ? "unknown" : report?.update;
    const updating = ["updating", "refreshing"].includes(this.updateState);
    const checking = !report && !unavailable;
    const label =
      this.updateState === "refreshing"
        ? translate(copy.checking)
        : updating
          ? translate(copy.updating)
          : translate(copy.updateCodex);
    const summary = updatesText(this.updatesSummary(), checking);
    const latest = updatesText(
      report
        ? (report.latestVersion ?? translate(copy.unavailable))
        : unavailable
          ? translate(copy.unavailable)
          : translate(copy.checking2),
      checking,
    );
    const automatic = updatesText(
      report
        ? (AUTOMATIC_UPDATES_LABEL[report.automaticUpdates ?? ""] ??
            translate(copy.unknown))
        : unavailable
          ? translate(copy.unknown)
          : translate(copy.checking2),
      checking,
    );
    const updateDisabled =
      runtimeBusy ||
      this.snapshot?.phase !== "loaded" ||
      !codexRuntimeUpdateAvailable(status) ||
      !["available", "unknown"].includes(availability ?? "");
    return html`
      <section
        class="settings-codex-updates"
        aria-labelledby="settings-codex-updates-title"
      >
        <div>
          <h3 id="settings-codex-updates-title">${translate(copy.updates)}</h3>
          <p data-updates-summary>${summary}</p>
          <dl>
            <div>
              <dt>${translate(copy.latestVersion)}</dt>
              <dd data-updates-latest>${latest}</dd>
            </div>
            <div>
              <dt>${translate(copy.automaticUpdates)}</dt>
              <dd data-updates-automatic>${automatic}</dd>
            </div>
          </dl>
        </div>
        <button
          ${this.hints.button({
            id: "update-runtime",
            label,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="settings-button"
          data-action="open-codex-update"
          ?disabled=${updateDisabled}
          @click=${this.openUpdate}
        >${inlineIcon("CircleArrowUp", "", "settings-button-icon")}${label}</button>
      </section>
    `;
  }

  private updatesSummary() {
    const report = this.updates;
    if (this.updatesState === "unavailable") {
      return translate(copy.caffoldCouldNotCheckForCodexUpdateUpdatesProblem, {
        updatesProblem: this.updatesProblem,
      });
    }
    if (!report) {
      return translate(copy.checkingForUpdates);
    }
    const { installedVersion, runningVersion, latestVersion } = report;
    if (report.update === "available") {
      if (
        installedVersion &&
        runningVersion &&
        installedVersion !== runningVersion
      ) {
        return translate(copy.installedWhileRunning, {
          installedVersion,
          runningVersion,
        });
      }
      return runningVersion
        ? translate(copy.availableWhileRunning, {
            latestVersion,
            runningVersion,
          })
        : translate(copy.availableWhileInstalled, {
            latestVersion,
            installedVersion,
          });
    }
    if (report.update === "upToDate") {
      return translate(copy.appServerIsUpToDate);
    }
    const reason =
      report.problems?.latestVersion ??
      report.problems?.installation ??
      report.problems?.runtime;
    return reason
      ? translate(copy.caffoldCouldNotCheckForCodexUpdateReason, { reason })
      : translate(copy.caffoldCouldNotCheckForCodexUpdate);
  }

  private refresh(event: Event) {
    event.stopPropagation();
    this.refreshStatus();
    void this.reconcileUpdates();
  }

  private useResetCredit(event: Event) {
    const control = event.currentTarget as HTMLButtonElement;
    if (control.disabled) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent<RequestCodexResetCreditDetail>(
        CODEX_RESET_CREDIT_REQUEST_EVENT,
        {
          bubbles: true,
          composed: true,
          detail: {
            creditId: control.dataset.creditId || null,
            retry: control.dataset.retry === "true",
          },
        },
      ),
    );
  }

  private openRestart() {
    this.dispatchEvent(
      new CustomEvent(CODEX_RUNTIME_RESTART_REQUEST_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private openUpdate() {
    this.dispatchEvent(
      new CustomEvent(CODEX_RUNTIME_UPDATE_REQUEST_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private async copyInstallCommand() {
    try {
      await navigator.clipboard.writeText(CODEX_INSTALL_COMMAND);
      this.copyState = "copied";
    } catch {
      this.copyState = "failed";
    }
  }
}

// Readiness and Connection report the check itself, so they always answer.
// Every other row on the page is unknown until that check comes back, and
// holds its place rather than reporting an install or a limit nobody looked
// for.
function agentRows(
  snapshot: CodexStatusSnapshot | null,
  readinessLabel: string,
): SettingsDetailRow[] {
  const status = snapshot?.status;
  const readiness = status?.readiness;
  const answered = (value: string) => (readiness ? value : undefined);
  const connection = CONNECTION_PRESENTATION[codexConnection(status)];
  return [
    {
      key: "readiness",
      label: translate(copy.readiness),
      value: readinessLabel,
      state: readinessState(readiness),
    },
    {
      key: "connection",
      label: translate(copy.connection),
      value: connection.label,
      state: connection.state,
    },
    {
      key: "account",
      label: translate(copy.account),
      value: answered(formatCodexAccount(status)),
    },
    {
      key: "plan",
      label: translate(copy.plan),
      value: answered(formatCodexPlan(status)),
    },
    {
      key: "runtime-version",
      label: translate(copy.appServerVersion),
      value: answered(
        readiness?.runningAppServerVersion ?? translate(copy.unknown),
      ),
    },
    {
      key: "minimum",
      label: translate(copy.minimumAppServerVersion),
      value: answered(
        readiness?.minimumSupportedVersion ?? translate(copy.unknown),
      ),
    },
    ...(readiness?.runningAppServerVersion &&
    readiness.managedExecutable?.version === readiness.runningAppServerVersion
      ? []
      : [
          {
            key: "managed-version",
            label: translate(copy.installedAppServerVersion),
            value: answered(
              readiness?.managedExecutable?.version ?? translate(copy.unknown),
            ),
          },
        ]),
  ];
}

function cliRows(snapshot: CodexStatusSnapshot | null): SettingsDetailRow[] {
  const readiness = snapshot?.status?.readiness;
  const answered = (value: string) => (readiness ? value : undefined);
  return [
    {
      key: "cli-version",
      label: translate(copy.cLIVersion),
      value: answered(
        readiness?.detectedExecutable?.version ?? translate(copy.notDetected),
      ),
    },
    {
      key: "cli-path",
      label: translate(copy.cLIPath),
      value: answered(
        readiness?.detectedExecutable?.path ?? translate(copy.notDetected),
      ),
    },
    {
      key: "cli-minimum",
      label: translate(copy.minimumCLIVersion),
      value: answered(
        readiness?.minimumSupportedVersion ?? translate(copy.unknown),
      ),
    },
    {
      key: "managed-path",
      label: translate(copy.appServerPath),
      value: answered(
        readiness?.managedExecutable?.path ?? translate(copy.unknown),
      ),
    },
  ];
}

function creditKey(credit: CodexResetCredit) {
  return typeof credit.id === "string" && credit.id.trim() ? credit.id : "";
}

function settled(before: string, after: string) {
  return (
    ["restarting", "updating", "refreshing"].includes(before) &&
    ["succeeded", "failed"].includes(after)
  );
}

// Text still being checked is the shared loading phrase.
function updatesText(text: string, checking: boolean) {
  return checking
    ? html`<caffold-loading-text>${text}</caffold-loading-text>`
    : text;
}

function codexConnection(status: CodexStatus | null | undefined) {
  if (!status?.readiness) {
    return "pending";
  }
  return status?.diagnostics?.processConnected ? "available" : "unavailable";
}

function readinessState(readiness: CodexReadiness | null | undefined) {
  if (!readiness) {
    return "";
  }
  if (readiness.state === "ready") {
    return "positive";
  }
  if (
    [
      "missing",
      "unsupportedInstall",
      "updateRequired",
      "signInRequired",
      "restartRequired",
    ].includes(readiness.state)
  ) {
    return "attention";
  }
  return "negative";
}

/** Only the windows Codex reported get a row; the rest were never metered. */
function usageWindowRows(
  status: CodexStatus | null | undefined,
): SettingsDetailRow[] {
  return codexRateWindows(status).map(
    ({ limitId, limitName, name, window }) => ({
      key: limitId ? `${limitId}:${name}` : name,
      label: limitName
        ? `${formatRateWindowLabel(window, name)} · ${limitName}`
        : formatRateWindowLabel(window, name),
      value: usageWindowValue(window),
    }),
  );
}

/** One window as its row reads: how much is used, and when it lets go. */
function usageWindowValue(window: CodexRateWindow) {
  const used = translate(copy.percentUsed, {
    percent: formatUsedPercent(window),
  });
  const reset = formatRateReset(window);
  return reset === "-"
    ? used
    : translate(copy.usedResetsReset, { used, reset });
}

function repairDescription(readiness: CodexReadiness | null | undefined) {
  if (readiness?.reasonCode === "appServerCommandsUnavailable") {
    return translate(copy.detectedCLILacksAppServerDaemonCommandsCaffoldUses);
  }
  return (
    (
      {
        missing: translate(
          copy.codexTasksRequireOfficialStandaloneCLIBecauseItIncludes,
        ),
        unsupportedInstall: translate(
          copy.installationDoesNotProvideSupportedAppServerDaemonInstall,
        ),
        updateRequired: translate(
          copy.updateOfficialStandaloneCLIWithRequiredCommandBelowCaffold,
        ),
        signInRequired: translate(copy.runCodexInTerminalAndCompleteSignInThen),
        restartRequired: translate(
          copy.confirmSharedRuntimeRestartBelowUseInstalledCodexVersion,
        ),
        incompatible: translate(
          copy.installedVersionPassedMinimumCheckButRequiredAppServer,
        ),
        error: translate(
          copy.retryReadinessCheckDiagnosticBelowCanHelpIdentifyUnclassified,
        ),
      } as Record<string, string>
    )[readiness?.state ?? ""] ??
    translate(copy.refreshCanonicalCodexReadinessDiagnosis)
  );
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-codex-page": CaffoldSettingsCodexPage;
  }

  interface HTMLElementEventMap {
    [CODEX_RESET_CREDIT_REQUEST_EVENT]: CustomEvent<RequestCodexResetCreditDetail>;
  }
}
