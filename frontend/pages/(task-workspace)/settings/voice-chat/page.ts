import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { requestJson } from "#app/api/request.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { inlineIcon } from "#components/icons.js";
import {
  type Config,
  label,
  type Service,
  settings,
  showVoiceEntry,
} from "../../voice-chat/model.js";
import { copy } from "./page.locale.js";

import iconStyle from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import switchStyle from "#app/component-styles/switch.css.js";
import "../components/detail-list.js";
import styles from "./page.css.js";

@customElement("caffold-settings-voice-chat-page")
export class VoiceChatSettings extends CaffoldElement {
  static override styles = [
    scopedStyle(switchStyle, ".visible-switch"),
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(iconStyle, ".settings-button-icon"),
    styles,
  ];

  @state() private accessor config: Config | null = null;
  @state() private accessor error = false;
  @state() private accessor busy = false;

  private readonly hints = new ActionHints(this);
  private readonly port = new ScrollSurfaces(this);
  private revision = 0;

  activate() {
    void this.load();
  }

  deactivate() {
    this.revision++;
    this.config = null;
    this.busy = false;
  }

  private async load(update?: unknown) {
    const revision = ++this.revision;
    this.busy = true;
    this.error = false;

    try {
      if (update) {
        await requestJson(
          "/api/voice-chat/settings",
          {},
          { method: "PUT", body: update },
        );
      }

      const config = await settings();
      if (revision !== this.revision) return;
      this.config = config;
      showVoiceEntry(config.visible);
    } catch {
      if (revision === this.revision) this.error = true;
    } finally {
      if (revision === this.revision) this.busy = false;
    }
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope({ scopeId: "settings:voice-chat", ...pull });
  }

  scrollSurfaceScope(pull: ScrollSurfacePull = {}) {
    return this.port.scope({
      label: message(copy.title),
      scopeId: "settings:voice-chat",
      ...pull,
    });
  }

  private async saveKey(event: SubmitEvent, provider: string) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const key = new FormData(form).get("key");

    await this.load({ save: { provider, key } });
    if (!this.error) form.reset();
  }

  override render() {
    const visible = message(copy.visible);
    return html`
      <div class="settings-content-scroll" ${this.port.surface({ id: "voice-chat" })}>
        <div class="settings-content-section">
          <header><p>${message(copy.description)}</p></header>
          <label class="visible-toggle">
            <strong>${visible}</strong>
            <input
              type="checkbox"
              class="visible-switch"
              role="switch"
              ${this.hints.switch({
                id: "visible",
                label: visible,
                action: ACTION_HINT_ACTION.CONTROL_SWITCH_TOGGLE,
              })}
              .checked=${this.config?.visible ?? true}
              ?disabled=${this.busy || !this.config}
              @change=${(e: Event) => this.load({ visible: (e.target as HTMLInputElement).checked })}
            />
          </label>
          ${this.error ? this.loadError() : nothing}
          ${this.config?.providers.map((service) => this.keyProvider(service))}
        </div>
      </div>
    `;
  }

  private loadError() {
    const retry = message(copy.retry);
    return html`
      <p role="alert">
        ${message(copy.error)}
        <button
          class="settings-button"
          ${this.hints.button({
            id: "retry",
            label: retry,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          @click=${() => this.load()}
        >${inlineIcon("RefreshCw", "", "settings-button-icon")}${retry}</button>
      </p>
    `;
  }

  private keyProvider({ provider, models, configured }: Service) {
    const name = label(provider);
    const key = message(configured ? copy.replaceAPIKey : copy.aPIKey);
    const rows = [
      {
        key: "model",
        label: message(copy.model),
        value: models.join(", "),
        kind: "code",
      },
      {
        key: "api-key",
        label: message(copy.aPIKey),
        value: message(configured ? copy.saved : copy.notSaved),
      },
    ];

    if (provider === "openai") {
      rows.push({
        key: "permissions",
        label: message(copy.permissions),
        value: message(copy.openaiAccess),
      });
    }

    return html`
      <section class="settings-voice-provider">
        <h2>${name}</h2>
        <caffold-settings-detail-list .rows=${rows}></caffold-settings-detail-list>
        <form
          class="settings-voice-key"
          @submit=${(event: SubmitEvent) => this.saveKey(event, provider)}
        >
          <label for=${provider}>${key}</label>
          <div class="settings-voice-key-row">
            <input
              ${this.hints.textbox({
                id: `key:${provider}`,
                label: `${name} ${key}`,
                action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS,
              })}
              id=${provider}
              name="key"
              type="password"
              required
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder=${configured ? message(copy.enterNewKeyReplaceSavedOne) : ""}
              ?disabled=${this.busy}
            />
            <button
              ${this.hints.button({
                id: `save:${provider}`,
                label: `${name} ${message(copy.save)}`,
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              class="settings-button"
              type="submit"
              ?disabled=${this.busy}
            >
              ${inlineIcon("Save", "", "settings-button-icon")}${message(copy.saveKey)}
            </button>
            <button
              ${this.hints.button({
                id: `remove:${provider}`,
                label: `${name} ${message(copy.delete)}`,
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              class="settings-button"
              ?hidden=${!configured}
              type="button"
              data-emphasis="danger"
              ?disabled=${this.busy}
              @click=${() => this.load({ remove: provider })}
            >
              ${inlineIcon("Trash2", "", "settings-button-icon")}${message(copy.delete)}
            </button>
          </div>
        </form>
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-voice-chat-page": VoiceChatSettings;
  }
}
