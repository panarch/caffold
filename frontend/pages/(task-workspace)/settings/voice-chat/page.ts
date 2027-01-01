import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { requestJson } from "#app/api/request.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { displayFailure, message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import {
  type Config,
  label,
  settings,
  showVoiceEntry,
} from "../../voice-chat/model.js";
import "../components/provider-list.js";
import type {
  CaffoldSettingsProviderList,
  SettingsKeyRemoveDetail,
  SettingsKeySaveDetail,
  SettingsProviderRow,
} from "../components/provider-list.js";
import { copy } from "./page.locale.js";

import iconStyle from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import switchStyle from "#app/component-styles/switch.css.js";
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
  // Why the last key change failed, until its dialog closes.
  @state() private accessor keyFailure: Pick<Error, "message"> | null = null;

  private readonly hints = new ActionHints(this);
  private readonly port = new ScrollSurfaces(this);
  private readonly providers = new DrawnRef<CaffoldSettingsProviderList>(this);
  private revision = 0;

  activate() {
    void this.load();
  }

  deactivate() {
    this.revision++;
    this.config = null;
    this.busy = false;
    this.keyFailure = null;
    this.providers.value?.closeKeyDialog({ focusOpener: false });
  }

  // Resolves `false` once a later read, or leaving the page, has taken over.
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
      if (revision !== this.revision) return false;
      this.config = config;
      showVoiceEntry(config.visible);
    } catch {
      if (revision === this.revision) this.error = true;
    } finally {
      if (revision === this.revision) this.busy = false;
    }
    return revision === this.revision;
  }

  actionHintScope(pull: ActionHintPull = {}) {
    const scope = { scopeId: "settings:voice-chat", ...pull };
    return mergeActionHintScopes(
      this.hints.scope(scope),
      this.providers.value?.actionHintScope(scope),
    );
  }

  keyboardNavigationContexts() {
    return this.providers.value?.keyboardNavigationContexts() ?? [];
  }

  scrollSurfaceScope(pull: ScrollSurfacePull = {}) {
    return this.port.scope({
      label: message(copy.title),
      scopeId: "settings:voice-chat",
      ...pull,
    });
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
          <caffold-settings-provider-list
            ${drawn(this.providers)}
            .rows=${this.providerRows()}
            .locked=${this.busy}
            .busy=${this.busy}
            .keyFailure=${this.keyFailure?.message ?? ""}
            @caffold:settings-key-save=${this.saveKey}
            @caffold:settings-key-remove=${this.removeKey}
            @caffold:settings-key-close=${this.dismissKeyFailure}
          ></caffold-settings-provider-list>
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

  private providerRows(): SettingsProviderRow[] {
    const services = this.config?.providers ?? [];
    return services.map(({ provider, models, configured }) => ({
      id: provider,
      name: label(provider),
      detail: models.join(", "),
      key: { saved: configured, notes: keyNotes(provider) },
    }));
  }

  private saveKey({
    detail: { provider },
  }: CustomEvent<SettingsKeySaveDetail>) {
    const key = this.providers.value?.typedKey ?? "";
    void this.changeKey({ save: { provider, key } });
  }

  private removeKey({
    detail: { provider },
  }: CustomEvent<SettingsKeyRemoveDetail>) {
    void this.changeKey({ remove: provider });
  }

  private async changeKey(update: unknown) {
    const revision = ++this.revision;
    this.busy = true;
    this.keyFailure = null;

    try {
      await requestJson(
        "/api/voice-chat/settings",
        {},
        { method: "PUT", body: update },
      );
    } catch (error) {
      if (revision !== this.revision) return;
      this.keyFailure = displayFailure(error, copy.keyCouldNotBeChanged);
      this.busy = false;
      return;
    }

    if (revision !== this.revision) return;
    if (await this.load()) this.providers.value?.closeKeyDialog();
  }

  private dismissKeyFailure() {
    this.keyFailure = null;
  }
}

function keyNotes(provider: string) {
  const notes = [message(copy.keyIsUsedOnlyForVoiceChat)];
  if (provider === "openai") notes.push(message(copy.openaiAccess));
  return notes;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-voice-chat-page": VoiceChatSettings;
  }
}
