import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type ClaudeStatus,
  type ClaudeUpdates,
  getClaudeStatus,
  getClaudeUpdates,
  updateClaudeCode,
} from "#app/api.js";
import {
  directionalValue,
  messageParts,
  pluralRules,
  message as translate,
} from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./page.locale.js";
import "#components/loading-text.js";
import "./components/update-dialog.js";
import type { CaffoldSettingsClaudeUpdateDialog } from "./components/update-dialog.js";
import "../components/alert.js";
import "../components/detail-list.js";
import type { SettingsDetailRow } from "../components/detail-list.js";
import "../components/refresh-button.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";
import type { CaffoldSettingsRefreshButton } from "../components/refresh-button.js";
import {
  idleTimeoutValue,
  updateOutcomeMessage,
  usageWindowLabel,
  usageWindowValue,
} from "./display.js";
import {
  ClaudeSettingsLifecycle,
  type ClaudeSettingsSnapshot,
} from "./lifecycle.js";

import "../components/runtime.js";
import type { CaffoldSettingsRuntime } from "../components/runtime.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./page.css.js";

export const CLAUDE_RUNTIME_RESTART_REQUEST_EVENT =
  "caffold:request-claude-runtime-restart";

const CLAUDE_SERVICE_STATUS_URL = "https://status.claude.com";

// The agent block asks the same four questions of every installation, so its
// rows stand from the first paint and only their values arrive later.
const AGENT_ROWS: readonly SettingsDetailRow[] = Object.freeze([
  Object.freeze({
    key: "version",
    get label() {
      return translate(copy.version);
    },
  }),
  Object.freeze({
    key: "path",
    get label() {
      return translate(copy.path);
    },
    kind: "code" as const,
  }),
  Object.freeze({
    key: "account",
    get label() {
      return translate(copy.account);
    },
  }),
  Object.freeze({
    key: "plan",
    get label() {
      return translate(copy.plan);
    },
  }),
]);

type UsageWindow = NonNullable<ClaudeStatus["usage"]>["windows"][number];

@customElement("caffold-settings-claude-page")
export class CaffoldSettingsClaudePage extends CaffoldElement {
  @state()
  private accessor restartReport: { state?: string; message?: string } | null =
    null;

  private get restartState() {
    return this.restartReport?.state ?? "idle";
  }

  @state()
  private accessor updateReport: {
    state: "updating" | "succeeded" | "failed";
    message: string;
  } | null = null;

  private get updateState() {
    return this.updateReport?.state ?? "idle";
  }

  @state()
  private accessor updates: ClaudeUpdates | null = null;
  @state()
  private accessor updatesState: "idle" | "loading" | "loaded" | "unavailable" =
    "idle";
  @state()
  private accessor updatesProblem = "";
  @state()
  private accessor status: ClaudeStatus | null = null;
  @state()
  private accessor statusState: "idle" | "loading" | "loaded" | "unavailable" =
    "idle";
  @state()
  private accessor configDir: ClaudeSettingsSnapshot = {
    settings: null,
    ready: false,
    busy: false,
    retry: false,
    message: "",
  };
  // The folder as typed and not yet saved. While there is none, the field
  // shows the saved folder.
  @state()
  private accessor draft: string | null = null;

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

  private readonly runtime = new DrawnRef<CaffoldSettingsRuntime>(this);
  private readonly updateDialog =
    new DrawnRef<CaffoldSettingsClaudeUpdateDialog>(this);
  private readonly configDirLifecycle = new ClaudeSettingsLifecycle({
    onChange: (snapshot) => {
      this.configDir = snapshot;
    },
  });

  private operation = 0;
  private updatesOperation = 0;
  private active = false;

  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly refreshButton = new DrawnRef<CaffoldSettingsRefreshButton>(
    this,
  );

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
  }

  activate() {
    if (this.active) {
      return;
    }
    this.active = true;
    this.configDirLifecycle.activate();
    void this.reconcile();
    void this.reconcileUpdates();
  }

  deactivate() {
    if (!this.active) return;
    this.active = false;
    this.operation += 1;
    this.updatesOperation += 1;
    this.draft = null;
    this.configDirLifecycle.deactivate();
    this.runtime.value?.close();
    this.updateDialog.value?.close();
  }

  async reconcile() {
    if (!this.active || document.visibilityState === "hidden") return;
    const operation = ++this.operation;
    this.statusState = "loading";
    try {
      const status = await getClaudeStatus();
      if (operation !== this.operation) return;
      this.status = status;
      this.statusState = "loaded";
    } catch {
      if (operation !== this.operation) return;
      this.status = null;
      this.statusState = "unavailable";
    }
  }

  /**
   * Reads the update report while the page is shown. The newest release is
   * checked only here, never in the background.
   */
  async reconcileUpdates() {
    if (!this.active || document.visibilityState === "hidden") return;
    const operation = ++this.updatesOperation;
    this.updatesState = "loading";
    try {
      const updates = await getClaudeUpdates();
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

  setRestartState(value: { state?: string; message?: string } | null) {
    const before = this.restartState;
    this.restartReport = value ?? null;
    if (this.restartState === "restarted" && before !== "restarted") {
      // The runner block still shows the runner that just ended, and the
      // update report the sessions that ended with it.
      void this.reconcile();
      void this.reconcileUpdates();
    }
  }

  override render() {
    const unanswered = this.unansweredRows();
    const restarting = this.restartState === "restarting";
    const updating = this.updateState === "updating";

    const configDir = this.configDir;
    const saved = configDir.settings?.configDir ?? "";
    const typed = this.draft ?? saved;
    const changed = this.draft !== null && typed.trim() !== saved;
    const defaultConfigDir = configDir.settings?.defaultConfigDir;

    const updates = this.updates;
    const updatesUnavailable = this.updatesState === "unavailable";
    const checking = !updates && !updatesUnavailable;
    let latestVersion = translate(copy.checking);
    let channel = translate(copy.checking);
    if (updates) {
      latestVersion = updates.latestVersion ?? translate(copy.unavailable);
      channel = updates.channel ?? translate(copy.unknown);
    } else if (updatesUnavailable) {
      latestVersion = translate(copy.unavailable);
      channel = translate(copy.unknown);
    }

    const updateLabel = updating
      ? translate(copy.updating)
      : translate(copy.updateClaudeCode);
    const updateDisabled =
      restarting ||
      updating ||
      this.updatesState !== "loaded" ||
      !updates?.native ||
      updates.update === "upToDate";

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
              <p>${translate(copy.claudeCodeInstallationServerDrives)}</p>
              <a
                ${this.hints.link({
                  id: "service-status",
                  action: ACTION_HINT_ACTION.LINK_OPEN,
                })}
                class="settings-service-status"
                href=${CLAUDE_SERVICE_STATUS_URL}
                target="_blank"
                rel="noreferrer"
              >${translate(copy.serviceStatus)}</a>
            </div>
            <caffold-settings-refresh-button
              ${drawn(this.refreshButton)}
              .refreshing=${this.statusState === "loading"}
              @caffold:settings-refresh-intent=${this.refresh}
            ></caffold-settings-refresh-button>
          </header>
          <section aria-labelledby="settings-claude-usage-title">
            <h3 id="settings-claude-usage-title">${translate(copy.usage)}</h3>
            <caffold-settings-detail-list
              data-claude-usage
              .rows=${unanswered ?? this.usageRows()}
            ></caffold-settings-detail-list>
          </section>
          <section
            class="settings-claude-config-dir"
            aria-labelledby="settings-claude-config-dir-title"
            aria-busy=${String(configDir.busy)}
          >
            <h3 id="settings-claude-config-dir-title">${translate(copy.configDirectory)}</h3>
            <p
              id="settings-claude-config-dir-description"
              class="settings-claude-config-dir-description"
            >
              ${messageParts(copy.configDirectoryDescription, {
                variable: html`<code>CLAUDE_CONFIG_DIR</code>`,
              })}
            </p>
            <caffold-settings-alert
              class="settings-claude-config-dir-message"
              ?hidden=${!configDir.message}
            >${configDir.message}</caffold-settings-alert>
            <form
              class="settings-claude-config-dir-control"
              @submit=${this.saveConfigDir}
            >
              <input
                ${this.hints.textbox({
                  id: "config-dir",
                  label: translate(copy.focusConfigDirectory),
                  action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS,
                })}
                aria-labelledby="settings-claude-config-dir-title"
                aria-describedby="settings-claude-config-dir-description"
                name="configDir"
                dir="ltr"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                placeholder=${
                  defaultConfigDir
                    ? translate(copy.defaultDefaultConfigDir, {
                        defaultConfigDir: directionalValue(
                          defaultConfigDir,
                          "ltr",
                        ),
                      })
                    : translate(copy.default)
                }
                .value=${live(typed)}
                ?disabled=${!configDir.ready}
                @input=${(event: Event) => {
                  this.draft = (event.target as HTMLInputElement).value;
                }}
              >
              <div class="settings-claude-config-dir-actions">
                <button
                  ${this.hints.button({
                    id: "save-config-dir",
                    label: translate(copy.saveConfigDirectory),
                    action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                  })}
                  type="submit"
                  class="settings-button"
                  data-action="save-config-dir"
                  ?disabled=${!configDir.ready || !changed}
                >${inlineIcon("Save", "", "settings-button-icon")}${translate(copy.save)}</button>
                <button
                  ${this.hints.button({
                    id: "use-default-config-dir",
                    label: translate(copy.useDefaultConfigDirectory),
                    action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                  })}
                  type="button"
                  class="settings-button"
                  data-action="use-default-config-dir"
                  ?hidden=${!saved}
                  ?disabled=${!configDir.ready}
                  @click=${this.useDefaultConfigDir}
                >${inlineIcon("Undo2", "", "settings-button-icon")}${translate(copy.useDefault)}</button>
                <button
                  ${this.hints.button({
                    id: "retry-config-dir",
                    label: translate(copy.retryLoadingConfigDirectory),
                    action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                  })}
                  type="button"
                  class="settings-button"
                  data-action="retry-config-dir"
                  ?hidden=${!configDir.retry}
                  @click=${() => this.configDirLifecycle.retry()}
                >${inlineIcon("RefreshCw", "", "settings-button-icon")}${translate(copy.retry)}</button>
              </div>
            </form>
          </section>
          <section aria-labelledby="settings-claude-agent-title">
            <h3 id="settings-claude-agent-title">${translate(copy.agent)}</h3>
            <caffold-settings-detail-list
              data-claude-agent
              .rows=${unanswered ?? this.agentRows()}
            ></caffold-settings-detail-list>
          </section>
          <section
            class="settings-claude-updates"
            aria-labelledby="settings-claude-updates-title"
          >
            <div>
              <h3 id="settings-claude-updates-title">${translate(copy.updates)}</h3>
              <p data-updates-summary>${updatesText(this.updatesSummary(), checking)}</p>
              <dl>
                <div>
                  <dt>${translate(copy.latestVersion)}</dt>
                  <dd data-updates-latest>${updatesText(latestVersion, checking)}</dd>
                </div>
                <div>
                  <dt>${translate(copy.channel)}</dt>
                  <dd data-updates-channel>${updatesText(channel, checking)}</dd>
                </div>
              </dl>
            </div>
            <button
              ${this.hints.button({
                id: "update-runtime",
                label: updateLabel,
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              class="settings-button"
              data-action="open-claude-update"
              ?disabled=${updateDisabled}
              @click=${() => this.updateDialog.value?.open()}
            >${inlineIcon("CircleArrowUp", "", "settings-button-icon")}${updateLabel}</button>
          </section>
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
          <caffold-settings-claude-update-dialog
            ${drawn(this.updateDialog)}
            @caffold:claude-update-confirmed=${this.startUpdate}
          ></caffold-settings-claude-update-dialog>
          <section aria-label=${translate(copy.runtime)}>
            <caffold-settings-runtime ${drawn(this.runtime)}
              .description=${translate(copy.restartingStopsRunnerAndEveryClaudeSessionItHolds)}
              .rows=${unanswered ?? this.runnerRows()} .restarting=${restarting}
              .disabled=${updating}
              .message=${this.restartReport?.message} .failed=${this.restartState === "failed"}
              @caffold:runtime-restart-confirmed=${this.requestRestart}
            ></caffold-settings-runtime>
          </section>
        </div>
      </div>
    `;
  }

  keyboardNavigationContexts() {
    return mergeKeyboardNavigationContexts(
      this.runtime.value?.keyboardNavigationContexts() ?? [],
      this.updateDialog.value?.keyboardNavigationContexts() ?? [],
    );
  }

  actionHintScope({
    scopeId = "settings:claude",
    ...pull
  }: ActionHintPull = {}) {
    const own = this.hints.scope({ ...pull, scopeId });
    return mergeActionHintScopes(
      own,
      this.runtime.value?.actionHintScope({
        ...pull,
        scopeId,
        clipRoots: [
          this,
          this.scrollport.value as HTMLDivElement,
          ...(pull.clipRoots ?? []),
        ],
      }),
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
    scopeId = "settings:claude",
    label = translate(copy.claudeSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private updatesSummary() {
    const report = this.updates;
    if (this.updatesState === "unavailable") {
      return translate(copy.caffoldCouldNotCheckForClaudeCodeUpdate, {
        reason: this.updatesProblem,
      });
    }
    if (!report) {
      return translate(copy.checkingForUpdates);
    }

    const { installedVersion, latestVersion } = report;
    const behind = report.sessionsOnOtherVersions ?? 0;
    if (report.update === "upToDate") {
      return translate(copy.claudeCodeIsUpToDate);
    }
    if (report.update === "unknown") {
      const problems = report.problems ?? {};
      return translate(copy.caffoldCouldNotCheckForClaudeCodeUpdate, {
        reason:
          problems.settings ??
          problems.installation ??
          problems.channel ??
          problems.latestVersion ??
          "",
      });
    }
    const available =
      behind > 0
        ? translate(
            pluralRules().select(behind) === "one"
              ? copy.installedWhileSessionRunsAnother
              : copy.installedWhileSessionsRunAnother,
            { installedVersion, count: behind },
          )
        : translate(copy.availableWhileInstalled, {
            latestVersion,
            installedVersion,
          });
    return report.native
      ? available
      : `${available} ${translate(copy.updateItWithTheToolYouInstalledClaudeCodeWith)}`;
  }

  private agentRows(): readonly SettingsDetailRow[] {
    if (!this.status) {
      return AGENT_ROWS;
    }
    const values = agentValues(this.status);
    return AGENT_ROWS.map((row) => ({
      ...row,
      ...values[row.key as keyof typeof values],
    }));
  }

  private usageRows(): SettingsDetailRow[] {
    if (!this.status) {
      return [{ key: "windows", label: translate(copy.usageWindows) }];
    }
    const problem = this.status.problems?.usage;
    if (problem) {
      return [
        {
          key: "status",
          label: translate(copy.status),
          ...unavailableValue(problem),
        },
      ];
    }
    const windows = this.status.usage?.windows ?? [];
    if (windows.length === 0) {
      return [
        {
          key: "windows",
          label: translate(copy.usageWindows),
          value: translate(copy.noneReported),
        },
      ];
    }
    return windows.map((window, index) => ({
      key: usageWindowKey(window, index),
      label: usageWindowLabel(window),
      value: usageWindowValue(window),
    }));
  }

  private runnerRows(): SettingsDetailRow[] {
    if (!this.status) {
      return [{ key: "runner", label: translate(copy.runner) }];
    }
    const problem = this.status.problems?.runner;
    if (problem) {
      return [
        {
          key: "status",
          label: translate(copy.status),
          ...unavailableValue(problem),
        },
      ];
    }
    const runner = this.status.runner;
    if (!runner?.running) {
      return [
        {
          key: "runner",
          label: translate(copy.runner),
          value: translate(copy.notRunning),
        },
      ];
    }
    return [
      {
        key: "runner",
        label: translate(copy.runner),
        value: runner.pid
          ? translate(copy.runningPidPid, { pid: runner.pid })
          : translate(copy.running),
      },
      ...(Number.isFinite(runner.sessions)
        ? [
            {
              key: "sessions",
              label: translate(copy.sessions),
              value: `${runner.sessions}`,
            },
          ]
        : []),
      ...(runner.version
        ? [
            {
              key: "runner-build",
              label: translate(copy.runnerBuild),
              value: runner.version,
              kind: "code" as const,
            },
          ]
        : []),
      ...(Number.isFinite(runner.idleTimeoutSecs)
        ? [
            {
              key: "idle-timeout",
              label: translate(copy.idleTimeout),
              value: idleTimeoutValue(runner.idleTimeoutSecs ?? 0),
            },
          ]
        : []),
    ];
  }

  // A server that never answered leaves no block with anything of its own to
  // report, so all three collapse to the same line.
  private unansweredRows(): SettingsDetailRow[] | null {
    if (this.statusState !== "unavailable") {
      return null;
    }
    return [
      {
        key: "status",
        label: translate(copy.status),
        ...unavailableValue(translate(copy.serverDidNotAnswer)),
      },
    ];
  }

  private refresh(event: Event) {
    event.stopPropagation();
    void this.reconcile();
    void this.reconcileUpdates();
  }

  // The account and usage belong to the folder, so a saved folder reads them
  // again.
  private async saveConfigDir(event: Event) {
    event.preventDefault();
    if (this.draft === null) return;
    await this.keepConfigDir(this.draft.trim());
  }

  // An empty folder is the default, and what was typed is let go with it.
  private async useDefaultConfigDir(event: Event) {
    event.stopPropagation();
    await this.keepConfigDir("");
  }

  private async keepConfigDir(configDir: string) {
    if (await this.configDirLifecycle.save(configDir)) {
      this.draft = null;
      void this.reconcile();
    }
  }

  // Settings stays mounted while other screens show, so the update and what
  // it did outlast leaving this page. The server refuses one asked for while
  // a restart or update runs, whichever window asked.
  private async startUpdate(event: Event) {
    event.stopPropagation();
    this.updateReport = { state: "updating", message: "" };
    try {
      const outcome = await updateClaudeCode();
      this.updateReport = {
        state: "succeeded",
        get message() {
          return updateOutcomeMessage(outcome);
        },
      };
    } catch (error) {
      this.updateReport = {
        state: "failed",
        get message() {
          return error instanceof Error
            ? error.message
            : translate(copy.updateFailed);
        },
      };
    }
    void this.reconcile();
    void this.reconcileUpdates();
  }

  private requestRestart(event: Event) {
    event.stopPropagation();
    this.dispatchEvent(
      new CustomEvent(CLAUDE_RUNTIME_RESTART_REQUEST_EVENT, {
        bubbles: true,
        composed: true,
      }),
    );
  }
}

// Each source answered for itself, so each row reads for itself: a binary
// nobody could ask says nothing about the signed-in account.
function agentValues(status: ClaudeStatus) {
  const problems = status.problems ?? {};
  const executable = status.executable;
  const auth = status.auth;
  return {
    version: problems.executable
      ? unavailableValue(problems.executable)
      : { value: executable?.version ?? translate(copy.unknown) },
    path: problems.executable
      ? { value: translate(copy.unknown) }
      : { value: executable?.path ?? translate(copy.notDetected) },
    account: problems.auth
      ? unavailableValue(problems.auth)
      : { value: accountValue(auth), state: auth?.loggedIn ? "" : "negative" },
    plan: problems.auth
      ? { value: translate(copy.unknown) }
      : {
          value: auth?.subscription
            ? planLabel(auth.subscription)
            : translate(copy.none),
        },
  };
}

function accountValue(auth: ClaudeStatus["auth"]) {
  if (!auth?.loggedIn) {
    return translate(copy.signedOut);
  }
  const who = auth.email ?? translate(copy.signedIn);
  return auth.method ? `${who} · ${auth.method}` : who;
}

function planLabel(subscription: string) {
  return subscription.charAt(0).toUpperCase() + subscription.slice(1);
}

/** Windows are identified by what they meter, and by position when they are not. */
function usageWindowKey(window: UsageWindow | null | undefined, index: number) {
  return window?.model
    ? `model:${window.model}`
    : `kind:${window?.kind ?? index}`;
}

// Text still being checked is the shared loading phrase.
function updatesText(text: string, checking: boolean) {
  return checking
    ? html`<caffold-loading-text>${text}</caffold-loading-text>`
    : text;
}

function unavailableValue(problem: string) {
  return {
    value: translate(copy.unavailableProblem, { problem }),
    state: "negative",
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-claude-page": CaffoldSettingsClaudePage;
  }
}
