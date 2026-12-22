import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type CopilotStatus,
  getCopilotRuntime,
  getCopilotStatus,
  restartCopilotRuntime,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { displayFailure, message as translate } from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./page.locale.js";
import "../components/alert.js";
import "../components/detail-list.js";
import type { SettingsDetailRow } from "../components/detail-list.js";
import "../components/refresh-button.js";
import type { CaffoldSettingsRefreshButton } from "../components/refresh-button.js";
import {
  type CaffoldSettingsRuntime,
  runnerStatusRows,
} from "../components/runtime.js";
import { quotaRow } from "./usage.js";

import styles from "./page.css.js";

// A confirmed restart continues when Settings is hidden and can be rejoined on return.
type Control = "inactive" | "ready" | "restarting" | "restartingWhileAway";
type Intent = "activate" | "deactivate" | "restart" | "settle";
const transitions: Record<Control, Partial<Record<Intent, Control>>> = {
  inactive: { activate: "ready" },
  ready: { deactivate: "inactive", restart: "restarting" },
  restarting: { deactivate: "restartingWhileAway", settle: "ready" },
  restartingWhileAway: { activate: "restarting", settle: "inactive" },
};

@customElement("caffold-settings-copilot-page")
export class CaffoldSettingsCopilotPage extends CaffoldElement {
  static override styles = styles;

  @state() private accessor status: CopilotStatus | null = null;
  @state() private accessor loading = false;
  // Why the status could not be read; a restart's own failure is runtimeError.
  @state() private accessor error: Pick<Error, "message"> | null = null;
  @state() private accessor runtimeError: Pick<Error, "message"> | null = null;

  @state() private accessor control: Control = "inactive";
  @state() private accessor didRestart = false;
  private poll: ReturnType<typeof setTimeout> | null = null;
  private readonly runtime = new DrawnRef<CaffoldSettingsRuntime>(this);
  private read: AbortController | null = null;

  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly refreshButton = new DrawnRef<CaffoldSettingsRefreshButton>(
    this,
  );
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);

  activate() {
    if (this.transition("activate") && this.control === "ready") {
      void this.reconcile();
    }
  }

  deactivate() {
    if (this.transition("deactivate")) {
      this.cancelRead();
      this.runtime.value?.close();
    }
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
  }

  async reconcile() {
    if (this.control !== "ready" || document.visibilityState === "hidden") {
      return;
    }

    this.cancelRead();
    const read = new AbortController();
    this.read = read;
    this.loading = true;
    this.error = null;
    this.runtimeError = null;

    try {
      const status = await getCopilotStatus(read.signal);
      if (this.read === read) {
        this.status = status;
      }
    } catch (error) {
      if (this.read === read) {
        this.status = null;
        this.error = displayFailure(error, copy.couldNotReadCopilotStatus, {
          allowEmpty: true,
        });
      }
    } finally {
      if (this.read === read) {
        this.read = null;
        this.loading = false;
        this.pollDuringRestart();
      }
    }
  }

  private async restart() {
    if (
      !this.status?.runtime ||
      this.status.runtime.restarting ||
      !this.transition("restart")
    ) {
      return;
    }

    this.cancelRead();
    this.didRestart = false;
    this.runtimeError = null;
    try {
      this.status = await restartCopilotRuntime();
      this.didRestart = true;
    } catch (error) {
      this.runtimeError = displayFailure(
        error,
        copy.couldNotRestartCopilotRuntime,
        {
          allowEmpty: true,
        },
      );
    } finally {
      this.transition("settle");
      this.pollDuringRestart();
    }
  }

  private transition(intent: Intent) {
    const next = transitions[this.control][intent];
    if (!next) return false;
    this.control = next;
    return true;
  }

  private pollDuringRestart() {
    if (this.control === "ready" && this.status?.runtime?.restarting) {
      this.poll = setTimeout(() => void this.readRuntime(), 1000);
    }
  }

  private async readRuntime() {
    if (
      !this.status ||
      this.control !== "ready" ||
      document.visibilityState === "hidden"
    ) {
      return;
    }

    const read = new AbortController();
    this.read = read;
    try {
      const runtime = await getCopilotRuntime(read.signal);
      if (this.read === read) {
        this.status = { ...this.status, runtime };
        this.runtimeError = null;
      }
    } catch (error) {
      if (this.read === read) {
        this.runtimeError = displayFailure(
          error,
          copy.couldNotReadCopilotRunner,
          {
            allowEmpty: true,
          },
        );
      }
    } finally {
      if (this.read === read) {
        this.read = null;
        this.pollDuringRestart();
      }
    }
  }

  private cancelRead() {
    if (this.poll !== null) clearTimeout(this.poll);
    this.poll = null;
    this.read?.abort();
    this.read = null;
    this.loading = false;
  }

  override render() {
    const status = this.status;
    const installation = status?.installation;
    const version =
      installation?.version ??
      (installation?.state === "notInstalled"
        ? translate(copy.notInstalled)
        : translate(copy.unavailable));
    const account = status?.authenticated
      ? (status.login ?? translate(copy.signedIn))
      : status?.authenticated === false
        ? translate(copy.signedOut)
        : translate(copy.unavailable);
    const waiting = !status && this.loading;
    const usage = status?.authenticated ? status.usage : null;
    let runtimeMessage = "";
    if (this.runtimeError) runtimeMessage = this.runtimeError.message;
    else if (this.didRestart)
      runtimeMessage = translate(copy.copilotRunnerRestarted);
    const runtime = status?.runtime;
    const restarting =
      this.control === "restarting" || runtime?.restarting === true;
    const modelList =
      status?.authenticated && !status.modelsError ? status.models : null;
    const unavailable = waiting
      ? translate(copy.loading)
      : status?.authenticated === false
        ? translate(copy.signedOut)
        : translate(copy.unavailable);

    const rows: SettingsDetailRow[] = [
      {
        key: "account",
        label: translate(copy.gitHubAccount),
        value: waiting ? undefined : account,
      },
      {
        key: "plan",
        label: translate(copy.plan),
        value: waiting ? undefined : (usage?.plan ?? unavailable),
      },
      {
        key: "version",
        label: translate(copy.cLIVersion),
        value: waiting ? undefined : version,
      },
      {
        key: "cliPath",
        label: translate(copy.cLIPath),
        kind: "code",
        value: waiting
          ? undefined
          : (status?.cliPath ?? translate(copy.unavailable)),
      },
      {
        key: "protocol",
        label: translate(copy.sDKProtocol),
        value: waiting
          ? undefined
          : (status?.protocolVersion ?? translate(copy.unavailable)),
      },
    ];

    const usageRows = usage?.quotas.map(quotaRow) ?? [];
    const emptyUsage =
      usage && !usage.errors.length
        ? translate(copy.noUsageReported)
        : unavailable;

    return html`
      <div
        class="settings-content-scroll"
        ${drawn(this.scrollport)}
        ${this.surfaces.surface({
          id: "scroll",
          clipRoots: () => [this, this.scrollport.value],
        })}
      >
        <div class="settings-content-section">
          <header>
            <div>
              <p>${translate(copy.usesGitHubAccountSignedInCopilotCLIOnServer)}</p>
              <a class="settings-service-status"
                ${this.hints.link({ id: "service-status", action: ACTION_HINT_ACTION.LINK_OPEN })}
                href="https://www.githubstatus.com/" target="_blank" rel="noreferrer"
              >${translate(copy.serviceStatus)}</a>
            </div>
            <caffold-settings-refresh-button
              ${drawn(this.refreshButton)}
              .refreshing=${this.loading}
              .disabled=${restarting}
              @caffold:settings-refresh-intent=${this.reconcile}
            ></caffold-settings-refresh-button>
          </header>
          <caffold-settings-alert
            class="settings-copilot-message"
            ?hidden=${!this.error?.message}
          >${this.error?.message}</caffold-settings-alert>

          <section aria-labelledby="copilot-usage">
            <h3 id="copilot-usage">${translate(copy.usage)}</h3>
            ${
              usageRows.length
                ? html`<caffold-settings-detail-list .rows=${usageRows}></caffold-settings-detail-list>`
                : html`<p>${emptyUsage}</p>`
            }
            ${usage?.errors.map((message) => html`<p class="settings-copilot-problem" role="status">${message}</p>`)}
          </section>

          <section aria-labelledby="copilot-agent">
            <h3 id="copilot-agent">${translate(copy.agent)}</h3>
            <caffold-settings-detail-list .rows=${rows}></caffold-settings-detail-list>
            ${status?.error ? html`<p class="settings-copilot-problem" role="status">${status.error}</p>` : nothing}
          </section>

          <section aria-label=${translate(copy.runtime)}>
            <caffold-settings-runtime
              ${drawn(this.runtime)}
              .agentName=${"Copilot"}
              .description=${translate(copy.restartDescription)}
              .rows=${runnerStatusRows(runtime)}
              .disabled=${!runtime || restarting}
              .restarting=${restarting}
              .message=${runtimeMessage}
              .failed=${this.runtimeError !== null}
              @caffold:runtime-restart-confirmed=${this.restart}
            ></caffold-settings-runtime>
          </section>

          <section aria-labelledby="copilot-models">
            <h3 id="copilot-models">${modelList ? translate(copy.modelsLength, { length: modelList.length }) : translate(copy.models)}</h3>
            ${
              modelList?.length
                ? html`<ul class="models" role="list">${repeat(
                    modelList,
                    (model) => model.model,
                    (model) => html`<li>${model.displayName}</li>`,
                  )}</ul>`
                : html`<p>${modelList ? translate(copy.noModelsAvailable) : status?.modelsError || unavailable}</p>`
            }
          </section>
        </div>
      </div>
    `;
  }

  actionHintScope({
    scopeId = "settings:copilot",
    ...pull
  }: ActionHintPull = {}) {
    const own = this.hints.scope({ ...pull, scopeId });
    const childScope = {
      scopeId,
      clipRoots: [
        this,
        this.scrollport.value as HTMLDivElement,
        ...(pull.clipRoots ?? []),
      ],
    };
    return mergeActionHintScopes(
      own,
      this.refreshButton.value?.actionHintScope(childScope),
      this.runtime.value?.actionHintScope(childScope),
    );
  }

  keyboardNavigationContexts() {
    return this.runtime.value?.keyboardNavigationContexts() ?? [];
  }

  scrollSurfaceScope({
    scopeId = "settings:copilot",
    label = translate(copy.gitHubCopilotSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-copilot-page": CaffoldSettingsCopilotPage;
  }
}
