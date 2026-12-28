import { html, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type GooseStatus,
  getGooseStatus,
  refreshGoose,
  restartGooseRuntime,
  setGooseModelVisibility,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  displayFailure,
  isolateText,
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
import type {
  CaffoldGooseModelTree,
  VisibilityIntent,
} from "./components/model-tree.js";
import "./components/model-tree.js";
import styles from "./page.css.js";

type Control = "inactive" | "ready" | "requesting";
type Intent = "activate" | "deactivate" | "request" | "settled";

@customElement("caffold-settings-goose-page")
export class CaffoldSettingsGoosePage extends CaffoldElement {
  static override styles = styles;

  @state() private accessor control: Control = "inactive";
  @state() private accessor status: GooseStatus | null = null;
  // Why a read or refresh failed; a restart's own failure is runtimeError.
  @state() private accessor error: Pick<Error, "message"> | null = null;
  @state() private accessor runtimeError: Pick<Error, "message"> | null = null;
  @state() private accessor loading = false;
  @state() private accessor didRestart = false;

  private readonly tree = new DrawnRef<CaffoldGooseModelTree>(this);
  private readonly runtime = new DrawnRef<CaffoldSettingsRuntime>(this);
  private readonly refreshButton = new DrawnRef<CaffoldSettingsRefreshButton>(
    this,
  );

  private requestAction: (() => Promise<GooseStatus>) | null = null;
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
    if (this.control !== "ready" || document.visibilityState === "hidden")
      return;

    this.clearPoll();
    this.reading?.abort();
    const controller = new AbortController();
    this.reading = controller;
    const read = ++this.readGeneration;
    this.loading = true;
    try {
      const status = await getGooseStatus({ signal: controller.signal });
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
      status?.installation.state === "ready" &&
      !status.runtime.restarting
    ) {
      await this.run(() => refreshGoose(false));
    }
  }

  override render() {
    const status = this.status;
    const installation = status?.installation;
    const cli = installation && "version" in installation ? installation : null;
    const hasDefault = status?.providers.some((provider) =>
      provider.models.some((model) => model.visibility === "default"),
    );
    const problem =
      installation?.state === "unavailable" ? installation.error : "";
    const request = this.control === "requesting";
    const locked = request || !status || status.runtime.restarting;
    let runtimeMessage = "";
    if (this.runtimeError) runtimeMessage = this.runtimeError.message;
    else if (this.didRestart)
      runtimeMessage = translate(copy.gooseRunnerRestarted);

    return html`<div class="settings-content-scroll" ${drawn(this.scrollport)} ${this.surfaces.surface({ id: "scroll", clipRoots: () => [this, this.scrollport.value] })}>
      <div class="settings-content-section">
        <header>
          <div>
            <p>${translate(copy.runGooseTasksWithInstalledGooseCLI)}</p>
          </div>
          <caffold-settings-refresh-button ${drawn(this.refreshButton)}
            .refreshing=${this.loading || request} .disabled=${request || status?.runtime.restarting === true}
            @caffold:settings-refresh-intent=${() => this.run(refreshGoose)}
          ></caffold-settings-refresh-button>
        </header>
        <caffold-settings-alert class="settings-goose-message" ?hidden=${!this.error?.message}>${this.error?.message}</caffold-settings-alert>
        <section aria-labelledby="goose-install-title"><h3 id="goose-install-title">CLI</h3>
          <caffold-settings-detail-list .rows=${[
            {
              key: "version",
              label: translate(copy.version),
              value: cli?.version ?? (status ? "—" : undefined),
            },
            {
              key: "installation",
              label: translate(copy.installation),
              value: installation
                ? translate(copy[installation.state])
                : undefined,
            },
            {
              key: "path",
              label: translate(copy.path),
              value: cli
                ? isolateText(cli.executable, "ltr")
                : status
                  ? "—"
                  : undefined,
              kind: "code",
            },
          ]}></caffold-settings-detail-list>
          <p class="problem" ?hidden=${!problem}>${problem}</p>
          ${
            installation && "minimumVersion" in installation
              ? html`<p>${messageParts<string | TemplateResult>(
                  copy.installCli,
                  {
                    minimumVersion: installation.minimumVersion,
                    command: html`<code dir="ltr">goose</code>`,
                  },
                )}</p>`
              : nothing
          }
        </section>
        ${
          installation?.state === "ready"
            ? html`<section aria-labelledby="goose-model-title" aria-description=${hasDefault ? translate(copy.visibility) : nothing}>
              ${
                status?.providers.length
                  ? html`<caffold-goose-model-tree ${drawn(this.tree)}
                      .providers=${status.providers} .locked=${locked}
                      @caffold:goose-visibility-intent=${(e: CustomEvent<VisibilityIntent>) => this.run(() => setGooseModelVisibility(e.detail.key, e.detail.visible))}
                    >
                      <h3 id="goose-model-title" slot="title">${translate(copy.models)}</h3>
                      ${
                        hasDefault
                          ? nothing
                          : html`<p>${translate(copy.chooseModel)}</p>`
                      }
                    </caffold-goose-model-tree>`
                  : html`<h3 id="goose-model-title">${translate(copy.models)}</h3>
                        ${
                          request || this.loading || this.error
                            ? nothing
                            : html`<p>${translate(copy.configure)} <code dir="ltr">goose configure</code></p>`
                        }`
              }
            </section>`
            : nothing
        }
        <section aria-label=${translate(copy.runtime)}>
          <caffold-settings-runtime ${drawn(this.runtime)} .agentName=${"Goose"}
            .description=${translate(copy.restartingStopsRunnerAndEveryGooseSessionItHolds)}
            .rows=${runnerStatusRows(status?.runtime)} .disabled=${locked}
            .restarting=${status?.runtime.restarting === true || (request && this.requestAction === restartGooseRuntime)}
            .message=${runtimeMessage} .failed=${this.runtimeError !== null}
            @caffold:runtime-restart-confirmed=${() => this.run(restartGooseRuntime)}
          ></caffold-settings-runtime>
        </section>
      </div></div>
`;
  }

  actionHintScope({
    scopeId = "settings:goose",
    ...pull
  }: ActionHintPull = {}) {
    return mergeActionHintScopes(
      this.hints.scope({ ...pull, scopeId }),
      this.tree.value?.actionHintScope({
        ...pull,
        scopeId,
        clipRoots: [
          this,
          this.scrollport.value as HTMLDivElement,
          ...(pull.clipRoots ?? []),
        ],
      }),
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
    scopeId = "settings:goose",
    label = translate(copy.gooseSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  keyboardNavigationContexts() {
    return this.runtime.value?.keyboardNavigationContexts() ?? [];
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

  private async run(action: () => Promise<GooseStatus>) {
    if (!this.transition("request")) return;

    this.loading = false;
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
        this.didRestart = action === restartGooseRuntime;
      }
    } catch (error) {
      if (generation === this.generation) {
        if (action === restartGooseRuntime) this.runtimeError = message(error);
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

  private accept(status: GooseStatus) {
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
    if (status.runtime.restarting)
      this.poll = setTimeout(() => {
        void this.reconcile();
      }, 1000);
  }

  private clearPoll() {
    if (this.poll !== null) clearTimeout(this.poll);
    this.poll = null;
  }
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
    "caffold-settings-goose-page": CaffoldSettingsGoosePage;
  }
}
