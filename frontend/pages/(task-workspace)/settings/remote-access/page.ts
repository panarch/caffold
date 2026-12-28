import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message as translate } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import { copy as localeCopy } from "./page.locale.js";
import "../components/alert.js";
import "../components/note.js";
import {
  TailscaleLifecycle,
  type TailscaleSnapshot,
  type TailscaleState,
  tailscaleQrCodeUrl,
} from "./tailscale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./page.css.js";

const STATE_COPY: Readonly<
  Record<TailscaleState, { label: string; detail: string }>
> = Object.freeze({
  notInstalled: {
    get label() {
      return translate(localeCopy.tailscaleNotInstalled);
    },
    get detail() {
      return translate(
        localeCopy.installTailscaleOnHostSetUpOptionalAccessFrom,
      );
    },
  },
  disconnected: {
    get label() {
      return translate(localeCopy.tailscaleDisconnected);
    },
    get detail() {
      return translate(localeCopy.connectHostTailnetBeforeEnablingCaffoldServe);
    },
  },
  serveOff: {
    get label() {
      return translate(localeCopy.readyEnable);
    },
    get detail() {
      return translate(
        localeCopy.tailscaleConnectedEnableCaffoldSPrivateTailnetOnlyServe,
      );
    },
  },
  configuring: {
    get label() {
      return translate(localeCopy.configuringPrivateAccess);
    },
    get detail() {
      return translate(localeCopy.caffoldEnablingTailscaleServeMapping);
    },
  },
  disabling: {
    get label() {
      return translate(localeCopy.turningPrivateAccessOff);
    },
    get detail() {
      return translate(localeCopy.caffoldDisablingTailscaleServeMapping);
    },
  },
  ready: {
    get label() {
      return translate(localeCopy.privateAccessReady);
    },
    get detail() {
      return translate(localeCopy.caffoldAvailablePermittedDevicesOnTailnet);
    },
  },
  unavailable: {
    get label() {
      return translate(localeCopy.remoteAccessUnavailable);
    },
    get detail() {
      return translate(
        localeCopy.caffoldCannotUseTailscaleServeRightNowAnotherTarget,
      );
    },
  },
  failed: {
    get label() {
      return translate(localeCopy.remoteAccessSetupFailed);
    },
    get detail() {
      return translate(
        localeCopy.latestTailscaleStatusCheckOrServeOperationDidNot,
      );
    },
  },
});

@customElement("caffold-settings-remote-access-page")
export class CaffoldSettingsRemoteAccessPage extends CaffoldElement {
  @state()
  private accessor snapshot: TailscaleSnapshot = {
    status: null,
    statusFresh: false,
    busy: false,
    message: "",
    retryIntent: null,
  };
  @state()
  private accessor copyState: "idle" | "copied" | "failed" = "idle";

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

  private active = false;
  readonly lifecycle = new TailscaleLifecycle({
    onChange: (snapshot) => {
      const previousUrl = this.snapshot.status?.tailnetUrl ?? "";
      this.snapshot = snapshot;
      if (snapshot.status?.tailnetUrl !== previousUrl) {
        this.copyState = "idle";
      }
    },
  });

  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.deactivate();
  }

  activate() {
    if (this.active) return;
    this.active = true;
    this.lifecycle.activate();
  }

  deactivate() {
    this.active = false;
    this.lifecycle.deactivate();
  }

  override render() {
    const { status, statusFresh, busy, message, retryIntent } = this.snapshot;
    const state = status?.state ?? null;
    const copy = status
      ? (STATE_COPY[status.state] ?? STATE_COPY.failed)
      : message
        ? {
            label: translate(localeCopy.remoteAccessStatusUnavailable),
            detail: translate(
              localeCopy.caffoldCouldNotReadCurrentTailscaleStatusRetryWhen,
            ),
          }
        : {
            label: translate(localeCopy.checkingRemoteAccess),
            detail: translate(
              localeCopy.readingTailscaleStatusFromCaffoldServer,
            ),
          };

    const canManage = statusFresh === true && status?.canManage === true;
    const previewRemaining =
      state === "serveOff" && status?.preview === "ready";
    const previewProblem =
      state === "ready" && !!status?.preview && status.preview !== "ready";
    const previewWarning = previewRemaining
      ? translate(localeCopy.previewRemaining)
      : previewProblem
        ? translate(localeCopy.previewProblem)
        : "";
    const retryShown =
      (previewProblem && canManage) ||
      Boolean(retryIntent) ||
      state === "failed" ||
      state === "unavailable";
    const url = state === "ready" ? (status?.tailnetUrl ?? null) : null;

    const copyLabel =
      this.copyState === "copied"
        ? translate(localeCopy.copied)
        : translate(localeCopy.copyLink);
    const copyMessage =
      this.copyState === "failed"
        ? translate(localeCopy.linkCouldNotBeCopiedSelectAddressAndCopy)
        : this.copyState === "copied"
          ? translate(localeCopy.privateAccessAddressCopied)
          : "";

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
              <p>
                ${translate(localeCopy.useTailscaleServeReachCaffoldServerPrivatelyFromAnother)}
              </p>
              <p>
                ${translate(localeCopy.remoteAccessOptionalCaffoldContinuesWorkLocallyOnHost)}
              </p>
            </div>
            <button
              ${this.hints.button({
                id: "refresh",
                label: translate(localeCopy.refresh),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              class="settings-button"
              data-action="refresh"
              ?disabled=${busy}
              @click=${this.refresh}
            >${inlineIcon("RefreshCw", "", "settings-button-icon")}${translate(localeCopy.refresh)}</button>
          </header>
          <section
            class="settings-remote-status"
            data-state=${state ?? (message ? "requestFailed" : "checking")}
            aria-busy=${String(busy)}
          >
            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
              aria-labelledby="settings-remote-state-label"
            >
              <h2 id="settings-remote-state-label">${copy.label}</h2>
              <p data-status-detail>${copy.detail}</p>
              ${previewWarning ? html`<p data-preview-warning>${previewWarning}</p>` : nothing}
              <p
                class="settings-remote-diagnostic"
                data-status-diagnostic
                ?hidden=${!status?.diagnosticMessage}
              >${status?.diagnosticMessage ?? ""}</p>
              <p
                class="settings-remote-diagnostic"
                data-status-failure-detail
                ?hidden=${!status?.failureDetail}
              ><samp>${status?.failureDetail ?? ""}</samp></p>
            </div>
            <div class="settings-remote-actions">
              <button
                ${this.hints.button({
                  id: "enable",
                  label: translate(localeCopy.enable),
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="button"
                class="settings-button"
                data-emphasis="primary"
                data-action="enable"
                ?hidden=${!(canManage && state === "serveOff")}
                ?disabled=${busy}
                @click=${this.enable}
              >${inlineIcon("Power", "", "settings-button-icon")}${translate(localeCopy.enable)}</button>
              <button
                ${this.hints.button({
                  id: "disable",
                  label: translate(localeCopy.disable),
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="button"
                class="settings-button"
                data-action="disable"
                ?hidden=${!(canManage && (state === "ready" || previewRemaining))}
                ?disabled=${busy}
                @click=${this.disable}
              >${inlineIcon("PowerOff", "", "settings-button-icon")}${translate(localeCopy.disable)}</button>
              <button
                ${this.hints.button({
                  id: "retry",
                  label: translate(localeCopy.retry),
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="button"
                class="settings-button"
                data-action="retry"
                ?hidden=${!retryShown}
                ?disabled=${busy}
                @click=${this.retry}
              >${inlineIcon("RefreshCw", "", "settings-button-icon")}${translate(localeCopy.retry)}</button>
            </div>
          </section>
          <caffold-settings-note
            class="settings-remote-readonly"
            ?hidden=${statusFresh !== true || status?.canManage !== false}
          >
            ${translate(localeCopy.serveSettingsAreReadOnlyFromDeviceChangeThem)}
          </caffold-settings-note>
          <caffold-settings-alert
            class="settings-remote-message"
            ?hidden=${!message}
          >${message}</caffold-settings-alert>
          <section
            class="settings-remote-ready"
            aria-labelledby="settings-remote-address-title"
            ?hidden=${!url}
          >
            <div class="settings-remote-handoff">
              <div>
                <h2 id="settings-remote-address-title">
                  ${translate(localeCopy.privateAccessAddress)}
                </h2>
                <p>
                  ${translate(localeCopy.tailnetURLPrivateDevicesAndUsersPermittedOnSame)}
                </p>
                <div class="settings-remote-address">
                  <code data-tailnet-address>${url ?? ""}</code>
                  <div class="settings-remote-link-actions">
                    <button
                      ${this.hints.button({
                        id: "copy-link",
                        label: copyLabel,
                        action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                      })}
                      type="button"
                      class="settings-button"
                      data-action="copy"
                      @click=${this.copyLink}
                    >${inlineIcon("Copy", "", "settings-button-icon")}${copyLabel}</button>
                    <a
                      ${this.hints.link({
                        id: "open-link",
                        label: translate(
                          localeCopy.openPrivateAccessAddressInNewTab,
                        ),
                        action: ACTION_HINT_ACTION.LINK_OPEN,
                        when: Boolean(url),
                      })}
                      class="settings-button"
                      data-emphasis="primary"
                      data-action="open"
                      href=${url ?? nothing}
                      target="_blank"
                      rel="noopener noreferrer"
                    >${inlineIcon("ExternalLink", "", "settings-button-icon")}${translate(localeCopy.openLink)}</a>
                  </div>
                </div>
                <p
                  class="settings-remote-copy-message"
                  role="status"
                  aria-live="polite"
                  ?hidden=${this.copyState === "idle"}
                >${copyMessage}</p>
                <div class="settings-remote-prerequisite">
                  <h3>${translate(localeCopy.onOtherDevice)}</h3>
                  <p>
                    ${translate(localeCopy.installTailscaleThenSignInAccountPermittedOnSame)}
                  </p>
                </div>
              </div>
              <figure>
                <img
                  class="settings-remote-qr"
                  data-qr-code
                  src=${url ? tailscaleQrCodeUrl(url) : nothing}
                  data-tailnet-url=${url ?? nothing}
                  alt=${translate(localeCopy.qRCodeForPrivateAccessAddress)}
                >
                <figcaption>
                  ${translate(localeCopy.scanExactPrivateAccessAddressShownHere)}
                </figcaption>
              </figure>
            </div>
          </section>
        </div>
      </div>
    `;
  }

  actionHintScope({
    scopeId = "settings:remote-access",
    ...pull
  }: ActionHintPull = {}) {
    return this.hints.scope({ ...pull, scopeId });
  }

  scrollSurfaceScope({
    scopeId = "settings:remote-access",
    label = translate(localeCopy.remoteAccessSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private refresh() {
    void this.lifecycle.refresh();
  }

  private enable() {
    void this.lifecycle.setEnabled(true);
  }

  private disable() {
    void this.lifecycle.setEnabled(false);
  }

  private retry() {
    void this.lifecycle.retry();
  }

  private async copyLink() {
    const url = this.snapshot.status?.tailnetUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      this.copyState = "copied";
    } catch {
      this.copyState = "failed";
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-remote-access-page": CaffoldSettingsRemoteAccessPage;
  }
}
