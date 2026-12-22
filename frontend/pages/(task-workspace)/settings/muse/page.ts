import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import type { ActionHintPull } from "#app/action-hints.js";
import { getMuseStatus, type MuseStatus } from "#app/api.js";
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

import styles from "./page.css.js";

@customElement("caffold-settings-muse-page")
export class CaffoldSettingsMusePage extends CaffoldElement {
  static override styles = styles;

  @state() private accessor status: MuseStatus | null = null;
  @state() private accessor loading = false;
  @state() private accessor error: Pick<Error, "message"> | null = null;
  private active = false;
  private read: AbortController | null = null;

  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly refreshButton = new DrawnRef<CaffoldSettingsRefreshButton>(
    this,
  );
  private readonly surfaces = new ScrollSurfaces(this);

  activate() {
    if (this.active) return;
    this.active = true;
    void this.reconcile();
  }

  deactivate() {
    this.active = false;
    this.cancelRead();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
  }

  async reconcile() {
    if (!this.active || document.visibilityState === "hidden") {
      return;
    }

    this.cancelRead();
    const read = new AbortController();
    this.read = read;
    this.loading = true;
    this.error = null;

    try {
      const status = await getMuseStatus(read.signal);
      if (this.read === read) {
        this.status = status;
      }
    } catch (error) {
      if (this.read === read) {
        this.status = null;
        this.error = displayFailure(error, copy.couldNotReadMuseStatus, {
          allowEmpty: true,
        });
      }
    } finally {
      if (this.read === read) {
        this.read = null;
        this.loading = false;
      }
    }
  }

  private cancelRead() {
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
    const unavailable = translate(copy.unavailable);
    const waiting = !status && this.loading;
    const account = status?.account;
    const login =
      account?.state === "loggedOut"
        ? translate(copy.signedOut)
        : (account?.label ??
          (account ? translate(copy.signedIn) : unavailable));
    const usage = status?.usage;

    const rows: SettingsDetailRow[] = [
      {
        key: "account",
        label: translate(copy.account),
        value: waiting ? undefined : login,
      },
      ...(usage?.tier
        ? [{ key: "plan", label: translate(copy.plan), value: usage.tier }]
        : []),
      {
        key: "version",
        label: translate(copy.cLIVersion),
        value: waiting ? undefined : version,
      },
      {
        key: "cliPath",
        label: translate(copy.cLIPath),
        kind: "code",
        value: waiting ? undefined : (status?.cliPath ?? unavailable),
      },
      {
        key: "daemon",
        label: translate(copy.daemon),
        value: waiting ? undefined : (status?.daemonVersion ?? unavailable),
      },
    ];

    const usageRows: SettingsDetailRow[] = [];
    for (const key of ["window", "weekly"] as const) {
      const period = usage?.[key];
      if (period)
        usageRows.push({
          key,
          label: translate(copy[key]),
          value: new Intl.NumberFormat(
            document.documentElement.lang || undefined,
            { style: "percent", maximumFractionDigits: 1 },
          ).format(period.usedPercent / 100),
        });
    }

    const modelList = status?.models;
    const error =
      this.error?.message ||
      status?.error ||
      (status?.workspaceTrust === false ? translate(copy.trust) : "");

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
              <p>${translate(copy.description)}</p>
            </div>
            <caffold-settings-refresh-button
              ${drawn(this.refreshButton)}
              .refreshing=${this.loading}
              @caffold:settings-refresh-intent=${this.reconcile}
            ></caffold-settings-refresh-button>
          </header>
          <caffold-settings-alert
            ?hidden=${!error}
          >${error}</caffold-settings-alert>

          ${
            usage
              ? html`<section aria-labelledby="muse-usage">
                <h3 id="muse-usage">${translate(copy.usage)}</h3>
                ${
                  usageRows.length
                    ? html`<caffold-settings-detail-list .rows=${usageRows}></caffold-settings-detail-list>`
                    : html`<p>${translate(copy.noUsageReported)}</p>`
                }
              </section>`
              : nothing
          }

          <section aria-labelledby="muse-agent">
            <h3 id="muse-agent">${translate(copy.agent)}</h3>
            <caffold-settings-detail-list .rows=${rows}></caffold-settings-detail-list>
          </section>

          <section aria-labelledby="muse-models">
            <h3 id="muse-models">${modelList ? translate(copy.modelsLength, { length: modelList.length }) : translate(copy.models)}</h3>
            ${
              modelList?.length
                ? html`<ul class="models" role="list">${repeat(
                    modelList,
                    (model) => model.model,
                    (model) => html`<li>${model.displayName}</li>`,
                  )}</ul>`
                : html`<p>${modelList ? translate(copy.noModelsAvailable) : waiting ? translate(copy.loading) : unavailable}</p>`
            }
          </section>
        </div>
      </div>
    `;
  }

  actionHintScope({ scopeId = "settings:muse", ...pull }: ActionHintPull = {}) {
    const childScope = {
      scopeId,
      clipRoots: [
        this,
        this.scrollport.value as HTMLDivElement,
        ...(pull.clipRoots ?? []),
      ],
    };
    return this.refreshButton.value?.actionHintScope(childScope);
  }

  scrollSurfaceScope({
    scopeId = "settings:muse",
    label = translate(copy.museSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-muse-page": CaffoldSettingsMusePage;
  }
}
