import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import {
  getPushConfig,
  getPushInstallations,
  type PushInstallation,
  removePushInstallation,
  upsertPushInstallation,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  displayLocale,
  pluralRules,
  message as translate,
} from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import {
  applicationServerKey,
  getOrCreatePushClientId,
  installationLabel,
  type NotificationState,
  notificationState,
  pushSupport,
  shortPushClientId,
  subscriptionPayload,
} from "./lifecycle.js";
import "../components/alert.js";
import { copy as localeCopy } from "./page.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./page.css.js";

const STATE_COPY: Readonly<
  Record<NotificationState, { label: string; detail: string }>
> = Object.freeze({
  unsupported: {
    get label() {
      return translate(localeCopy.unsupported);
    },
    get detail() {
      return translate(
        localeCopy.browserDoesNotProvideRequiredNotificationServiceWorkerAnd,
      );
    },
  },
  "not-installed": {
    get label() {
      return translate(localeCopy.installCaffoldFirst);
    },
    get detail() {
      return translate(
        localeCopy.onDeviceWebPushAvailableOnlyAfterCaffoldAdded,
      );
    },
  },
  denied: {
    get label() {
      return translate(localeCopy.blockedByBrowser);
    },
    get detail() {
      return translate(
        localeCopy.notificationPermissionDeniedReEnableItInBrowserOr,
      );
    },
  },
  "granted-not-subscribed": {
    get label() {
      return translate(localeCopy.permissionGrantedNotSubscribed);
    },
    get detail() {
      return translate(
        localeCopy.browserHasPermissionButNoActiveCaffoldPushRegistration,
      );
    },
  },
  syncing: {
    get label() {
      return translate(localeCopy.syncing);
    },
    get detail() {
      return translate(
        localeCopy.reconcilingBrowserWithCaffoldSStoredSubscriptionState,
      );
    },
  },
  subscribed: {
    get label() {
      return translate(localeCopy.subscribed);
    },
    get detail() {
      return translate(
        localeCopy.browserWillReceiveNotificationsForTerminalTaskTurns,
      );
    },
  },
  disabled: {
    get label() {
      return translate(localeCopy.disabled);
    },
    get detail() {
      return translate(localeCopy.notificationsAreOffForBrowserInstallation);
    },
  },
});

@customElement("caffold-settings-notifications-page")
export class CaffoldSettingsNotificationsPage extends CaffoldElement {
  @state()
  private accessor installations: PushInstallation[] = [];
  @state()
  private accessor state: NotificationState = "disabled";
  @state()
  private accessor notice: { message: () => string; failed: boolean } | null =
    null;

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

  private readonly iconsReady = () => this.requestUpdate();

  private active = false;
  private operation = 0;
  private readonly clientId = safeClientId();
  private browserSubscription: PushSubscription | null = null;
  private serverState = "unknown";
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);

  activate() {
    this.active = true;
    void this.reconcile();
  }

  deactivate() {
    this.active = false;
    this.operation += 1;
  }

  async reconcile() {
    const operation = ++this.operation;
    const support = pushSupport(window);
    if (!this.clientId || !support.supported || support.requiresInstallation) {
      this.state = notificationState({
        ...support,
        permission: window.Notification?.permission ?? "default",
        hasSubscription: false,
        serverState: "unknown",
      });
      return;
    }
    this.state = "syncing";
    this.notice = null;
    this.browserSubscription = null;
    try {
      const [registration, response] = await Promise.all([
        navigator.serviceWorker.ready,
        getPushInstallations(this.clientId),
      ]);
      if (!this.isCurrent(operation)) return;
      let subscription = await registration.pushManager.getSubscription();
      this.serverState = response.currentState;
      this.installations = response.installations ?? [];

      if (this.serverState === "revoked") {
        if (subscription) {
          await subscription.unsubscribe();
          subscription = null;
        }
      } else if (subscription) {
        const label = await installationLabel();
        const summary = await upsertPushInstallation(
          this.clientId,
          subscriptionPayload(subscription, label),
        );
        this.serverState = "subscribed";
        this.installations = upsertSummary(this.installations, summary);
      } else if (this.serverState === "subscribed") {
        await removePushInstallation(this.clientId);
        this.serverState = "revoked";
        this.installations = this.installations.filter(
          (item) => item.clientId !== this.clientId,
        );
        this.notice = {
          message: () =>
            translate(
              localeCopy.staleServerRegistrationWasRemovedBecauseBrowserNoLonger,
            ),
          failed: false,
        };
      }

      if (!this.isCurrent(operation)) return;
      this.browserSubscription = subscription;
      this.syncState(support);
    } catch (error) {
      if (!this.isCurrent(operation)) return;
      this.notice = {
        message: () =>
          (error as Error | null)?.message ??
          translate(localeCopy.notificationStateCouldNotBeLoaded),
        failed: true,
      };
      this.syncState(support);
    }
  }

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
  }

  override render() {
    const copy = STATE_COPY[this.state] ?? STATE_COPY.disabled;
    const busy = this.state === "syncing";
    const canEnable = ["disabled", "granted-not-subscribed"].includes(
      this.state,
    );
    const canDisable = this.state === "subscribed";
    const installationCount = this.installations.length;
    const notice = this.notice?.message() ?? "";
    const installationCountLabel = translate(
      pluralRules().select(installationCount) === "one"
        ? localeCopy.oneBrowser
        : localeCopy.browsers,
      { count: installationCount.toLocaleString(displayLocale()) },
    );
    const installations = installationCount
      ? repeat(
          this.installations,
          (installation) => installation.clientId,
          (installation) => this.installation(installation, busy),
        )
      : html`<p class="settings-installation-empty">
          ${translate(localeCopy.noBrowsersAreCurrentlySubscribed)}
        </p>`;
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
                ${translate(localeCopy.receiveSystemNotificationWhenManagedTaskTurnCompletesFails)}
              </p>
              <p class="settings-notification-privacy">
                ${translate(localeCopy.notificationsIncludeOnlyCurrentTaskNameWithTerminalStatus)}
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
              @click=${this.reconcile}
            >${inlineIcon("RefreshCw", "", "settings-button-icon")}${translate(localeCopy.refresh)}</button>
          </header>
          <section
            class="settings-notification-status"
            data-state=${this.state}
            aria-labelledby="settings-notification-state-label"
          >
            <div>
              <h3 id="settings-notification-state-label">${copy.label}</h3>
              <p>${copy.detail}</p>
            </div>
            <div class="settings-notification-actions">
              ${
                canEnable
                  ? html`<button
                      ${this.hints.button({
                        id: "enable",
                        label: translate(localeCopy.enable),
                        action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                      })}
                      type="button"
                      class="settings-button"
                      data-emphasis
                      data-action="enable"
                      @click=${this.enable}
                    >${inlineIcon("Bell", "", "settings-button-icon")}${translate(localeCopy.enable)}</button>`
                  : nothing
              }
              ${
                canDisable
                  ? html`<button
                      ${this.hints.button({
                        id: "disable",
                        label: translate(localeCopy.disable),
                        action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                      })}
                      type="button"
                      class="settings-button"
                      data-action="disable"
                      @click=${this.disableCurrent}
                    >${inlineIcon("BellOff", "", "settings-button-icon")}${translate(localeCopy.disable)}</button>`
                  : nothing
              }
            </div>
          </section>
          ${
            this.notice?.failed
              ? html`<caffold-settings-alert
                class="settings-notification-message"
                ?hidden=${!notice}
              >${notice}</caffold-settings-alert>`
              : html`<p
                class="settings-notification-message"
                role="status"
                aria-live="polite"
                ?hidden=${!notice}
              >${notice}</p>`
          }
          <section
            class="settings-installations"
            aria-labelledby="settings-installations-title"
          >
            <header>
              <div>
                <h3 id="settings-installations-title">${translate(localeCopy.subscribedBrowsers)}</h3>
                <p>
                  ${translate(localeCopy.eachBrowserReceivesNotificationsIndependentlyShortIDsDistinguishSimilar)}
                </p>
              </div>
              <span>${installationCountLabel}</span>
            </header>
            <div class="settings-installation-list">${installations}</div>
          </section>
        </div>
      </div>
    `;
  }

  actionHintScope({
    scopeId = "settings:notifications",
    ...pull
  }: ActionHintPull = {}) {
    return this.hints.scope({ ...pull, scopeId });
  }

  scrollSurfaceScope({
    scopeId = "settings:notifications",
    label = translate(localeCopy.notificationSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private installation(installation: PushInstallation, busy: boolean) {
    const current = installation.clientId === this.clientId;
    const updated = formatTimestamp(installation.updatedAtMs);
    return html`
      <article>
        <div>
          <h4>${installation.installationLabel}</h4>
          <p>
            <code>${shortPushClientId(installation.clientId)}</code>
            ${current ? html`<strong> ${translate(localeCopy.browser)}</strong>` : nothing}
            <span>${translate(localeCopy.updatedUpdated, { updated })}</span>
          </p>
        </div>
        <button
          ${this.hints.button({
            id: `remove-installation:${installation.clientId}`,
            label: translate(localeCopy.removeInstallationLabel, {
              installationLabel: installation.installationLabel,
            }),
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="settings-button"
          data-action="remove-installation"
          data-client-id=${installation.clientId}
          ?disabled=${busy}
          @click=${() => this.removeInstallation(installation.clientId)}
        >${inlineIcon("Trash2", "", "settings-button-icon")}${translate(localeCopy.remove)}</button>
      </article>
    `;
  }

  // The permission request happens before any await, inside the Enable click
  // itself.
  private enable() {
    const permissionRequest = Notification.requestPermission();
    return this.subscribe(permissionRequest);
  }

  private async subscribe(permissionRequest: Promise<NotificationPermission>) {
    const operation = ++this.operation;
    this.state = "syncing";
    this.notice = null;
    try {
      const permission = await permissionRequest;
      if (permission !== "granted") {
        this.browserSubscription = null;
        this.serverState = "unknown";
        this.syncState(pushSupport(window));
        return;
      }
      const [registration, config] = await Promise.all([
        navigator.serviceWorker.ready,
        getPushConfig(),
      ]);
      if (!this.isCurrent(operation)) return;
      let subscription = await registration.pushManager.getSubscription();
      subscription ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(config.publicKey),
      });
      this.browserSubscription = subscription;
      const label = await installationLabel();
      const summary = await upsertPushInstallation(
        this.clientId,
        subscriptionPayload(subscription, label),
      );
      if (!this.isCurrent(operation)) return;
      this.browserSubscription = subscription;
      this.serverState = "subscribed";
      this.installations = upsertSummary(this.installations, summary);
      this.notice = {
        message: () => translate(localeCopy.notificationsEnabledForBrowser),
        failed: false,
      };
      this.syncState(pushSupport(window));
    } catch (error) {
      if (!this.isCurrent(operation)) return;
      this.notice = {
        message: () =>
          (error as Error | null)?.message ??
          translate(localeCopy.notificationsCouldNotBeEnabled),
        failed: true,
      };
      this.syncState(pushSupport(window));
    }
  }

  private async disableCurrent() {
    const operation = ++this.operation;
    this.state = "syncing";
    this.notice = null;
    try {
      await removePushInstallation(this.clientId);
      this.serverState = "revoked";
      this.installations = this.installations.filter(
        (item) => item.clientId !== this.clientId,
      );
      let localCleanupFailed = false;
      try {
        await this.browserSubscription?.unsubscribe();
      } catch {
        localCleanupFailed = true;
      }
      if (!this.isCurrent(operation)) return;
      if (!localCleanupFailed) {
        this.browserSubscription = null;
      }
      this.notice = {
        message: () =>
          localCleanupFailed
            ? translate(
                localeCopy.notificationsAreDisabledOnServerBrowserWillRetryLocal,
              )
            : translate(localeCopy.notificationsDisabledForBrowser),
        failed: false,
      };
      this.syncState(pushSupport(window));
    } catch (error) {
      if (!this.isCurrent(operation)) return;
      this.notice = {
        message: () =>
          (error as Error | null)?.message ??
          translate(localeCopy.notificationsCouldNotBeDisabled),
        failed: true,
      };
      this.syncState(pushSupport(window));
    }
  }

  private async removeInstallation(clientId: string) {
    if (!clientId) return;
    if (clientId === this.clientId) {
      await this.disableCurrent();
      return;
    }
    const operation = ++this.operation;
    this.state = "syncing";
    this.notice = null;
    try {
      await removePushInstallation(clientId);
      if (!this.isCurrent(operation)) return;
      this.installations = this.installations.filter(
        (item) => item.clientId !== clientId,
      );
      this.notice = {
        message: () => translate(localeCopy.browserInstallationRemoved),
        failed: false,
      };
      this.syncState(pushSupport(window));
    } catch (error) {
      if (!this.isCurrent(operation)) return;
      this.notice = {
        message: () =>
          (error as Error | null)?.message ??
          translate(localeCopy.browserInstallationCouldNotBeRemoved),
        failed: true,
      };
      this.syncState(pushSupport(window));
    }
  }

  private syncState(support: ReturnType<typeof pushSupport>) {
    this.state = notificationState({
      ...support,
      permission: Notification.permission,
      hasSubscription: Boolean(this.browserSubscription),
      serverState: this.serverState,
    });
  }

  private isCurrent(operation: number) {
    return this.active && operation === this.operation;
  }
}

function safeClientId() {
  try {
    return getOrCreatePushClientId();
  } catch {
    return "";
  }
}

function upsertSummary(
  installations: PushInstallation[],
  summary: PushInstallation,
) {
  return [
    summary,
    ...installations.filter((item) => item.clientId !== summary.clientId),
  ];
}

function formatTimestamp(timestamp: number | undefined) {
  if (!Number.isFinite(timestamp)) {
    return translate(localeCopy.recently);
  }
  return new Intl.DateTimeFormat(displayLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(timestamp ?? 0));
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-notifications-page": CaffoldSettingsNotificationsPage;
  }
}
