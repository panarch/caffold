import { html, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type AntigravityStatus,
  getAntigravityStatus,
  refreshAntigravity,
  restartAntigravityRuntime,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  displayFailure,
  displayLocale,
  messageParts,
  message as translate,
} from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { copy } from "./page.locale.js";
import "../components/alert.js";
import "../components/detail-list.js";
import "../components/refresh-button.js";
import type { CaffoldSettingsRefreshButton } from "../components/refresh-button.js";
import {
  type CaffoldSettingsRuntime,
  runnerStatusRows,
} from "../components/runtime.js";

import styles from "./page.css.js";

type Control = "inactive" | "ready" | "requesting";
type Intent = "activate" | "deactivate" | "request" | "settled";

@customElement("caffold-settings-antigravity-page")
export class CaffoldSettingsAntigravityPage extends CaffoldElement {
  static override styles = styles;

  @state() private accessor control: Control = "inactive";
  @state() private accessor status: AntigravityStatus | null = null;
  // Why a read or refresh failed; a restart's own failure is runtimeError.
  @state() private accessor error: Pick<Error, "message"> | null = null;
  @state() private accessor runtimeError: Pick<Error, "message"> | null = null;
  @state() private accessor loading = false;
  @state() private accessor didRestart = false;

  private readonly runtime = new DrawnRef<CaffoldSettingsRuntime>(this);
  private readonly refreshButton = new DrawnRef<CaffoldSettingsRefreshButton>(
    this,
  );

  private requestAction: (() => Promise<AntigravityStatus>) | null = null;
  private generation = 0;
  private readGeneration = 0;
  private reading: AbortController | null = null;
  private poll: ReturnType<typeof setTimeout> | null = null;

  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });

  activate() {
    if (!this.transition("activate")) return;
    void this.reconcile(true);
  }

  deactivate() {
    if (!this.transition("deactivate")) return;
    this.generation += 1;
    this.requestAction = null;
    this.readGeneration += 1;
    this.reading?.abort();
    this.reading = null;
    this.clearPoll();
    this.loading = false;
    this.didRestart = false;
    this.runtime.value?.close();
    // An accepted refresh or restart survives browser navigation.
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
  }

  async reconcile(refreshOnEntry = false) {
    if (this.control === "inactive" || document.visibilityState === "hidden")
      return;

    this.clearPoll();
    this.reading?.abort();
    const controller = new AbortController();
    this.reading = controller;
    const read = ++this.readGeneration;
    this.loading = true;
    try {
      const status = await getAntigravityStatus({ signal: controller.signal });
      if (read !== this.readGeneration) return;
      this.accept(status);
      this.error = null;
    } catch (error) {
      if (read !== this.readGeneration || controller.signal.aborted) return;
      this.status = null;
      this.error = message(error);
    } finally {
      if (read === this.readGeneration) {
        this.loading = false;
        this.reading = null;
        this.schedulePoll();
      }
    }

    const status = this.status;
    if (
      refreshOnEntry &&
      read === this.readGeneration &&
      status?.installation.ready === true &&
      !status.refreshing &&
      !status.runtime.restarting
    ) {
      await this.run(refreshAntigravity);
    }
  }

  override render() {
    const status = this.status;
    const installation = status?.installation;
    const auth = status?.auth;
    const verified = auth?.verified;
    const installed = installation?.installed === true;
    const request = this.control === "requesting";
    const locked =
      request || !status || status.refreshing || status.runtime.restarting;
    let runtimeMessage = "";
    if (this.runtimeError) runtimeMessage = this.runtimeError.message;
    else if (this.didRestart)
      runtimeMessage = translate(copy.antigravityRunnerRestarted);

    return html`<div class="settings-content-scroll" ${drawn(this.scrollport)} ${this.surfaces.surface({ id: "scroll", clipRoots: () => [this, this.scrollport.value] })}>
      <div class="settings-content-section">
        <header>
          <div>
            <p>${translate(copy.runAntigravityTasksWithInstalledAntigravityCLI)}</p>
            <a class="settings-service-status"
              ${this.hints.link({ id: "service-status", action: ACTION_HINT_ACTION.LINK_OPEN })}
              href="https://aistudio.google.com/status" target="_blank" rel="noreferrer">${translate(copy.serviceStatus)}</a>
          </div>
          <caffold-settings-refresh-button ${drawn(this.refreshButton)}
            .refreshing=${this.loading || request || status?.refreshing === true} .disabled=${request || status?.refreshing === true || status?.runtime.restarting === true}
            @caffold:settings-refresh-intent=${() => this.run(refreshAntigravity)}
          ></caffold-settings-refresh-button>
        </header>
        <caffold-settings-alert class="settings-antigravity-message" ?hidden=${!this.error?.message}>${this.error?.message}</caffold-settings-alert>
        <section aria-labelledby="agy-usage-title"><h3 id="agy-usage-title">${translate(copy.usage)}</h3>
          <caffold-settings-detail-list .rows=${this.usageRows()}></caffold-settings-detail-list>
          <p class="problem" role="status" ?hidden=${!status?.usage?.error}>${status?.usage?.error}</p>
        </section>
        <section aria-labelledby="agy-install-title"><h3 id="agy-install-title">CLI</h3>
          <caffold-settings-detail-list .rows=${[
            {
              key: "version",
              label: translate(copy.version),
              value: installation?.version,
            },
            {
              key: "installation",
              label: translate(copy.installation),
              value: installation
                ? installation.installed === null
                  ? translate(copy.unavailable)
                  : installation.ready
                    ? translate(copy.ready)
                    : installed
                      ? translate(copy.updateRequired)
                      : translate(copy.notInstalled)
                : undefined,
            },
            {
              key: "path",
              label: translate(copy.path),
              value: installation?.executable ?? (status ? "—" : undefined),
              kind: "code",
            },
          ]}></caffold-settings-detail-list>
          <p class="problem" ?hidden=${!installation?.error}>${installation?.error}</p>
          ${
            installation && !installation.ready
              ? html`<p>${messageParts<string | TemplateResult>(
                  copy.installCli,
                  {
                    minimumVersion: installation.minimumVersion,
                    command: html`<code>agy</code>`,
                  },
                )}</p>`
              : nothing
          }
        </section>
        <section aria-labelledby="agy-account-title"><h3 id="agy-account-title">${translate(copy.googleAccount)}</h3>
          <caffold-settings-detail-list .rows=${[
            {
              key: "auth",
              label: translate(copy.authentication),
              value: auth
                ? verified
                  ? verified.authenticated
                    ? translate(copy.signedIn)
                    : translate(copy.signInWithCLI)
                  : translate(copy.notChecked)
                : undefined,
            },
            {
              key: "tier",
              label: translate(copy.plan),
              value: auth
                ? verified
                  ? (verified.tier?.name ?? translate(copy.notReported))
                  : translate(copy.notChecked)
                : undefined,
            },
          ]}></caffold-settings-detail-list>
          <p>${messageParts(copy.signInInstructions, { command: html`<code>agy</code>` })}</p>
        </section>
        <section aria-labelledby="agy-model-title"><h3 id="agy-model-title">${translate(copy.models)}</h3>
          <caffold-settings-detail-list .rows=${[{ key: "models", label: translate(copy.catalog), value: status ? (status.refreshing ? translate(copy.refreshing) : status.modelsError ? translate(copy.unavailable) : status.modelsAvailable ? translate(copy.available) : translate(copy.notYetLoaded)) : undefined }]}></caffold-settings-detail-list>
          <p class="problem" role="status" ?hidden=${!status?.modelsError}>${status?.modelsError}</p>
        </section>
        <section aria-label=${translate(copy.runtime)}>
          <caffold-settings-runtime ${drawn(this.runtime)} .agentName=${"Antigravity"}
            .description=${translate(copy.restartingStopsRunnerAndEveryAntigravitySessionItHolds)}
            .rows=${runnerStatusRows(status?.runtime)} .disabled=${locked}
            .restarting=${status?.runtime.restarting === true || (request && this.requestAction === restartAntigravityRuntime)}
            .message=${runtimeMessage} .failed=${this.runtimeError !== null}
            @caffold:runtime-restart-confirmed=${() => this.run(restartAntigravityRuntime)}
          ></caffold-settings-runtime>
        </section>
      </div></div>
`;
  }

  actionHintScope({
    scopeId = "settings:antigravity",
    ...pull
  }: ActionHintPull = {}) {
    return mergeActionHintScopes(
      this.hints.scope({ ...pull, scopeId }),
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
    scopeId = "settings:antigravity",
    label = translate(copy.antigravitySettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  keyboardNavigationContexts() {
    return this.runtime.value?.keyboardNavigationContexts() ?? [];
  }

  private usageRows() {
    const usage = this.status?.usage;
    if (!usage?.windows.length) {
      return [
        {
          key: "usage",
          label: translate(copy.usage),
          value: usage?.error
            ? translate(copy.unavailable)
            : this.status?.refreshing
              ? translate(copy.refreshing)
              : translate(copy.notYetLoaded),
        },
      ];
    }
    return usage.windows.map((window) => ({
      key: `${window.group}:${window.period}`,
      label: `${window.group} · ${window.period === "fiveHours" ? translate(copy.count5Hours) : translate(copy.weekly)}`,
      value: usageWindowValue(window),
    }));
  }

  private transition(intent: Intent) {
    const next: Partial<Record<Control, Partial<Record<Intent, Control>>>> = {
      inactive: { activate: "ready" },
      ready: { deactivate: "inactive", request: "requesting" },
      requesting: { deactivate: "inactive", settled: "ready" },
    };
    const target = next[this.control]?.[intent];
    if (!target) return false;
    this.control = target;
    return true;
  }

  private async run(action: () => Promise<AntigravityStatus>) {
    if (!this.transition("request")) return;

    this.requestAction = action;
    this.clearPoll();
    this.readGeneration += 1;
    this.reading?.abort();
    const generation = ++this.generation;
    this.error = null;
    this.runtimeError = null;
    this.didRestart = false;
    try {
      const status = await action();
      if (generation === this.generation) {
        this.accept(status);
        this.didRestart = action === restartAntigravityRuntime;
      }
    } catch (error) {
      if (generation === this.generation) {
        if (action === restartAntigravityRuntime)
          this.runtimeError = message(error);
        else this.error = message(error);
      }
    } finally {
      if (generation === this.generation) {
        this.requestAction = null;
        this.transition("settled");
        this.schedulePoll();
      }
    }
  }

  private accept(status: AntigravityStatus) {
    this.status = status;
  }

  private schedulePoll() {
    this.clearPoll();
    const status = this.status;
    if (
      this.control !== "ready" ||
      !status ||
      document.visibilityState === "hidden"
    )
      return;
    if (status.refreshing || status.runtime.restarting)
      this.poll = setTimeout(() => {
        void this.reconcile();
      }, 1000);
  }

  private clearPoll() {
    if (this.poll !== null) clearTimeout(this.poll);
    this.poll = null;
  }
}

function usageWindowValue(
  window: AntigravityStatus["usage"]["windows"][number],
) {
  const percent = translate(copy.percentUsed, {
    percent: Math.round(window.percent),
  });
  if (window.resetsAt === null) return percent;
  const date = new Date(window.resetsAt);
  if (Number.isNaN(date.getTime())) return percent;
  const sameDay = new Date().toDateString() === date.toDateString();
  const reset = new Intl.DateTimeFormat(displayLocale(), {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
  return translate(copy.percentResetsReset, { percent, reset });
}

function message(error: unknown) {
  return displayFailure(
    error,
    copy.serverDidNotConfirmActionRefreshStatusBeforeTrying,
    { allowEmpty: true },
  );
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-antigravity-page": CaffoldSettingsAntigravityPage;
  }
}
