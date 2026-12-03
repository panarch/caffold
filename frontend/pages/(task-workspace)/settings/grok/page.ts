import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { type GrokStatus, getGrokStatus } from "#app/api.js";
import { message } from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./page.locale.js";
import "../components/detail-list.js";
import type { SettingsDetailRow } from "../components/detail-list.js";
import "../components/refresh-button.js";
import { CaffoldElement } from "#app/caffold-element.js";
import type { CaffoldSettingsRefreshButton } from "../components/refresh-button.js";
import {
  onDemandValue,
  prepaidValue,
  usagePeriodLabel,
  usagePeriodValue,
} from "./display.js";

import styles from "./page.css.js";

const GROK_SERVICE_STATUS_URL = "https://status.x.ai";

// Every block asks the same questions of every installation, so its rows
// stand from the first paint and only their values arrive later.
const AGENT_ROWS = Object.freeze([
  Object.freeze({
    key: "version",
    get label() {
      return message(copy.version);
    },
  }),
  Object.freeze({
    key: "path",
    get label() {
      return message(copy.path);
    },
    kind: "code" as const,
  }),
]);
const ACCOUNT_ROWS = Object.freeze([
  Object.freeze({
    key: "account",
    get label() {
      return message(copy.account);
    },
  }),
  Object.freeze({
    key: "method",
    get label() {
      return message(copy.loginMethod);
    },
  }),
]);
const LEADER_ROWS = Object.freeze([
  Object.freeze({
    key: "leader",
    get label() {
      return message(copy.leader);
    },
  }),
  Object.freeze({
    key: "leader-build",
    get label() {
      return message(copy.leaderBuild);
    },
  }),
  Object.freeze({
    key: "socket",
    get label() {
      return message(copy.socket);
    },
    kind: "code" as const,
  }),
]);
const CONNECTION_ROWS = Object.freeze([
  Object.freeze({ key: "connection", label: "Caffold" }),
  Object.freeze({
    key: "auth-methods",
    get label() {
      return message(copy.signInMethods);
    },
  }),
]);

@customElement("caffold-settings-grok-page")
export class CaffoldSettingsGrokPage extends CaffoldElement {
  @state()
  private accessor status: GrokStatus | null = null;
  @state()
  private accessor statusState: "idle" | "loading" | "loaded" | "unavailable" =
    "idle";

  static override styles = styles;

  private operation = 0;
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
    void this.reconcile();
  }

  deactivate() {
    if (!this.active) return;
    this.active = false;
    this.operation += 1;
  }

  async reconcile() {
    if (!this.active || document.visibilityState === "hidden") return;
    const operation = ++this.operation;
    this.statusState = "loading";
    try {
      const status = await getGrokStatus();
      if (operation !== this.operation) return;
      this.status = status;
      this.statusState = "loaded";
    } catch {
      if (operation !== this.operation) return;
      this.status = null;
      this.statusState = "unavailable";
    }
  }

  override render() {
    const unanswered = this.unansweredRows();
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
              <p>${message(copy.grokCLIInstallationServerDrives)}</p>
              <a
                ${this.hints.link({
                  id: "service-status",
                  action: ACTION_HINT_ACTION.LINK_OPEN,
                })}
                class="settings-service-status"
                href=${GROK_SERVICE_STATUS_URL}
                target="_blank"
                rel="noreferrer"
              >${message(copy.serviceStatus)}</a>
            </div>
            <caffold-settings-refresh-button
              ${drawn(this.refreshButton)}
              .refreshing=${this.statusState === "loading"}
              @caffold:settings-refresh-intent=${this.refresh}
            ></caffold-settings-refresh-button>
          </header>
          <section aria-labelledby="settings-grok-usage-title">
            <h3 id="settings-grok-usage-title">${message(copy.usage)}</h3>
            <caffold-settings-detail-list
              data-grok-usage
              .rows=${unanswered ?? this.usageRows()}
            ></caffold-settings-detail-list>
          </section>
          <section aria-labelledby="settings-grok-agent-title">
            <h3 id="settings-grok-agent-title">${message(copy.agent)}</h3>
            <caffold-settings-detail-list
              data-grok-agent
              .rows=${unanswered ?? this.agentRows()}
            ></caffold-settings-detail-list>
          </section>
          <section aria-labelledby="settings-grok-account-title">
            <h3 id="settings-grok-account-title">${message(copy.account)}</h3>
            <caffold-settings-detail-list
              data-grok-account
              .rows=${unanswered ?? this.accountRows()}
            ></caffold-settings-detail-list>
          </section>
          <section aria-labelledby="settings-grok-leader-title">
            <h3 id="settings-grok-leader-title">${message(copy.leader)}</h3>
            <caffold-settings-detail-list
              data-grok-leader
              .rows=${unanswered ?? this.leaderRows()}
            ></caffold-settings-detail-list>
          </section>
          <section aria-labelledby="settings-grok-connection-title">
            <h3 id="settings-grok-connection-title">${message(copy.connection)}</h3>
            <caffold-settings-detail-list
              data-grok-connection
              .rows=${unanswered ?? this.connectionRows()}
            ></caffold-settings-detail-list>
          </section>
        </div>
      </div>
    `;
  }

  actionHintScope({ scopeId = "settings:grok", ...pull }: ActionHintPull = {}) {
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
    scopeId = "settings:grok",
    label = message(copy.grokSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private agentRows(): readonly SettingsDetailRow[] {
    if (!this.status) {
      return AGENT_ROWS;
    }
    const problem = this.status.problems?.executable;
    const executable = this.status.executable;
    return [
      {
        ...AGENT_ROWS[0],
        ...(problem
          ? unavailableValue(problem)
          : { value: executable?.version ?? message(copy.unknown) }),
      },
      {
        ...AGENT_ROWS[1],
        value: problem
          ? message(copy.unknown)
          : (executable?.path ?? message(copy.notDetected)),
      },
    ];
  }

  private accountRows(): readonly SettingsDetailRow[] {
    if (!this.status) {
      return ACCOUNT_ROWS;
    }
    const problem = this.status.problems?.auth;
    const auth = this.status.auth ?? {};
    const verified = auth.verified;
    const account = problem
      ? unavailableValue(problem)
      : verified
        ? {
            value: verified.authenticated
              ? signedInValue(verified)
              : message(copy.signedOut),
            state: verified.authenticated ? "" : "negative",
          }
        : auth.cachedSignIn
          ? {
              value: message(
                copy.cachedSignInPresentVerifiedOnceCaffoldConnected,
              ),
            }
          : { value: message(copy.signedOutNoCachedSignIn), state: "negative" };
    const method =
      verified?.mode ??
      this.status.connection?.defaultAuthMethod ??
      message(copy.unknown);
    return [
      { ...ACCOUNT_ROWS[0], ...account },
      { ...ACCOUNT_ROWS[1], value: problem ? message(copy.unknown) : method },
    ];
  }

  private usageRows(): SettingsDetailRow[] {
    if (!this.status) {
      return [{ key: "usage", label: message(copy.usage) }];
    }
    const problem = this.status.problems?.usage;
    if (problem) {
      return [
        {
          key: "usage",
          label: message(copy.usage),
          ...unavailableValue(problem),
        },
      ];
    }
    const usage = this.status.usage;
    if (!usage) {
      return [
        {
          key: "usage",
          label: message(copy.usage),
          value: message(copy.reportedOnceCaffoldConnected),
        },
      ];
    }
    return usageDetailRows(usage);
  }

  private leaderRows(): readonly SettingsDetailRow[] {
    if (!this.status) {
      return LEADER_ROWS;
    }
    const problem = this.status.problems?.leader;
    if (problem) {
      return [
        { ...LEADER_ROWS[0], ...unavailableValue(problem) },
        { ...LEADER_ROWS[1], value: message(copy.unknown) },
        {
          ...LEADER_ROWS[2],
          value: this.status.leader?.socketPath ?? message(copy.unknown),
        },
      ];
    }
    const leader = this.status.leader;
    const installed = installedVersion(this.status.executable?.version);
    return [
      {
        ...LEADER_ROWS[0],
        value: leader?.running
          ? leader.pid
            ? message(copy.runningPidPid, { pid: leader.pid })
            : message(copy.running)
          : leader?.socketStale
            ? message(copy.notRunningSocketFileRemainsAndReplacedOnNext)
            : message(copy.notRunningStartsWithFirstGrokTask),
      },
      {
        ...LEADER_ROWS[1],
        ...leaderBuildValue(leader, installed),
      },
      { ...LEADER_ROWS[2], value: leader?.socketPath ?? message(copy.unknown) },
    ];
  }

  private connectionRows(): readonly SettingsDetailRow[] {
    if (!this.status) {
      return CONNECTION_ROWS;
    }
    const problem = this.status.problems?.connection;
    const connection = this.status.connection ?? {};
    const methods = connection.authMethods ?? [];
    return [
      {
        ...CONNECTION_ROWS[0],
        ...(problem
          ? unavailableValue(problem)
          : { value: connectionValue(connection, this.status.leader) }),
      },
      {
        ...CONNECTION_ROWS[1],
        value: methods.length ? methods.join(" · ") : message(copy.unknown),
      },
    ];
  }

  // A server that never answered leaves no block with anything of its own to
  // report, so every block collapses to the same line.
  private unansweredRows(): SettingsDetailRow[] | null {
    if (this.statusState !== "unavailable") {
      return null;
    }
    return [
      {
        key: "status",
        label: message(copy.status),
        ...unavailableValue(message(copy.serverDidNotAnswer)),
      },
    ];
  }

  private refresh(event: Event) {
    event.stopPropagation();
    void this.reconcile();
  }
}

function usageDetailRows(
  usage: NonNullable<GrokStatus["usage"]>,
): SettingsDetailRow[] {
  const rows: SettingsDetailRow[] = [];
  if (Number.isFinite(usage.percent) || usage.period) {
    rows.push({
      key: "usage",
      label: usagePeriodLabel(usage.period),
      value: usagePeriodValue(usage),
    });
  }
  if (usage.onDemand) {
    rows.push({
      key: "on-demand",
      get label() {
        return message(copy.onDemand);
      },
      value: onDemandValue(usage.onDemand),
    });
  }
  if (usage.prepaid) {
    rows.push({
      key: "prepaid",
      label: message(copy.prepaid),
      value: prepaidValue(usage.prepaid),
    });
  }
  return rows.length
    ? rows
    : [
        {
          key: "usage",
          label: message(copy.usage),
          value: message(copy.noneReported),
        },
      ];
}

function signedInValue(verified: NonNullable<GrokStatus["auth"]["verified"]>) {
  const who = verified.email ?? message(copy.signedIn);
  return verified.subscriptionTier
    ? `${who} · ${verified.subscriptionTier}`
    : who;
}

/** The version number inside "grok 1.0.30 (04b7ffed98c6) [stable]". */
function installedVersion(version: string | null | undefined) {
  return version?.split(/\s+/).find((word) => /^\d+\.\d+/.test(word)) ?? null;
}

/** The running leader's build, and whether the installed executable has moved on. */
function leaderBuildValue(
  leader: GrokStatus["leader"],
  installed: string | null,
) {
  if (!leader?.running) {
    return { value: "—" };
  }
  if (!leader.version) {
    return { value: message(copy.unknown) };
  }
  if (installed && installed !== leader.version) {
    return {
      value: message(copy.versionDiffersFromInstalledInstalled, {
        version: leader.version,
        installed,
      }),
      state: "negative",
    };
  }
  return { value: leader.version };
}

function connectionValue(
  connection: Partial<GrokStatus["connection"]>,
  leader: GrokStatus["leader"],
) {
  switch (connection.state) {
    case "ready":
      return connection.agentVersion
        ? message(copy.connectedAgentAgentVersion, {
            agentVersion: connection.agentVersion,
          })
        : message(copy.connected);
    case "starting":
      return message(copy.connecting);
    case "reconnecting":
      return message(copy.reconnecting);
    case "stopping":
      return message(copy.shuttingDown);
    default:
      return leader?.running
        ? message(copy.notConnected)
        : message(copy.notConnectedConnectsWithFirstGrokTask);
  }
}

function unavailableValue(problem: string) {
  return {
    value: message(copy.unavailableProblem, { problem }),
    state: "negative",
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-grok-page": CaffoldSettingsGrokPage;
  }
}
