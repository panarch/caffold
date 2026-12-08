import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import {
  directionalValue,
  syncTextFieldDirection,
  message as translate,
} from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { copy } from "./page.locale.js";
import "../components/detail-list.js";
import "../components/alert.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import {
  VOICE_KEY_PROVIDERS,
  type VoiceKeyProvider,
  type VoiceSettings,
  VoiceSettingsLifecycle,
  type VoiceSettingsSnapshot,
  voiceReadinessKey,
} from "./lifecycle.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./page.css.js";

const PROVIDER_CHOICES = Object.freeze([
  {
    id: "whisper",
    label: "Whisper",
    get detail() {
      return translate(copy.transcribesOnHostAfterOneTimeModelDownload);
    },
  },
  {
    id: "openai",
    label: "OpenAI",
    get detail() {
      return translate(copy.sendsEachRecordingOpenAIWithAPIKeySavedHere);
    },
  },
  {
    id: "gemini",
    label: "Gemini",
    get detail() {
      return translate(copy.sendsEachRecordingGoogleGeminiWithAPIKeySaved);
    },
  },
  {
    id: "grok",
    label: "Grok",
    get detail() {
      return translate(copy.sendsEachRecordingGrokWithAPIKeySavedHere);
    },
  },
]);
const KEY_PROVIDER_NAMES: Readonly<Record<VoiceKeyProvider, string>> =
  Object.freeze({ openai: "OpenAI", gemini: "Gemini", grok: "Grok" });
const PROVIDER_DESCRIPTION =
  "settings-voice-description settings-voice-provider-note";

@customElement("caffold-settings-voice-page")
export class CaffoldSettingsVoicePage extends CaffoldElement {
  @state()
  private accessor snapshot: VoiceSettingsSnapshot = {
    settings: null,
    fresh: false,
    busy: false,
    retry: false,
    message: "",
    keywordsMessage: "",
  };

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

  private readonly iconsReady = () => this.requestUpdate();

  private active = false;
  // A half-written list is the person's, not the server's. While one is being
  // typed the saved list stops being written back over it.
  private editing = false;
  private announcedReadiness = "";
  private readonly lifecycle = new VoiceSettingsLifecycle({
    onChange: (snapshot) => {
      this.snapshot = snapshot;
      this.announceReadiness(snapshot.settings);
    },
  });
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly choiceLabels = new DrawnRefs<HTMLLabelElement>(this);
  private readonly keyInputs = new DrawnRefs<HTMLInputElement>(this);
  private readonly keywords = new DrawnRef<HTMLTextAreaElement>(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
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
    const { settings, fresh, busy, retry, message, keywordsMessage } =
      this.snapshot;
    const locked = busy || !fresh || !settings;
    const whisper = settings?.whisper ?? null;
    const whisperRows = [
      {
        key: "model",
        label: translate(copy.model),
        value: whisper?.model,
        kind: "code",
      },
      {
        key: "revision",
        label: translate(copy.revision),
        value: whisper?.revision.slice(0, 7),
        kind: "code",
      },
      {
        key: "status",
        label: translate(copy.status),
        value: whisperStatus(whisper),
      },
    ] as const;
    const downloadShown = Boolean(
      whisper && !whisper.installed && !whisper.downloading,
    );
    const removeShown = Boolean(whisper?.installed && !whisper.downloading);
    const whisperSelected = settings?.selected === "whisper";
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
              <p id="settings-voice-description">
                ${translate(copy.chooseHowVoiceInputFromTaskComposerBecomesText)}
              </p>
              <p id="settings-voice-provider-note">
                ${translate(copy.whisperRunsOnHostOpenAIGeminiAndGrokReceive)}
              </p>
              <p>
                ${translate(copy.onIPhoneOrIPadSafariKeepsAskingForMicrophone)}
              </p>
            </div>
            <button
              ${this.hints.button({
                id: "refresh",
                label: translate(copy.retryLoadingVoiceSettings),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              class="settings-button"
              data-action="refresh"
              ?hidden=${!retry}
              @click=${this.refresh}
            >${inlineIcon("RefreshCw", "", "settings-button-icon")}${translate(copy.retry)}</button>
          </header>
          <caffold-settings-alert
            class="settings-voice-message"
            ?hidden=${!message}
          >${message}</caffold-settings-alert>
          <fieldset
            class="settings-voice-options"
            aria-describedby=${PROVIDER_DESCRIPTION}
            aria-busy=${String(busy)}
          >
            <legend class="sr-only">${translate(copy.speechTextProvider)}</legend>
            ${PROVIDER_CHOICES.map(
              (choice) => html`
                <label ${drawn(this.choiceLabels.of(choice.id))}>
                  <input
                    ${this.hints.radio({
                      id: `provider:${choice.id}`,
                      label: translate(copy.useLabelForVoiceInput, {
                        label: choice.label,
                      }),
                      action: ACTION_HINT_ACTION.CONTROL_RADIO_SELECT,
                      when: settings?.selected !== choice.id,
                      anchor: () => this.choiceLabels.get(choice.id),
                    })}
                    type="radio"
                    name="voice-provider"
                    value=${choice.id}
                    .checked=${live(settings?.selected === choice.id)}
                    ?disabled=${locked}
                    @change=${this.chooseProvider}
                  >
                  <span class="settings-voice-option-copy">
                    <strong>${choice.label}</strong>
                    <span>${choice.detail}</span>
                  </span>
                </label>
              `,
            )}
          </fieldset>
          <section
            class="settings-voice-provider"
            data-provider="whisper"
            aria-labelledby="settings-voice-whisper-title"
          >
            <h2 id="settings-voice-whisper-title">Whisper</h2>
            <caffold-settings-detail-list
              .rows=${whisperRows}
            ></caffold-settings-detail-list>
            <caffold-settings-alert
              class="settings-voice-download-error"
              ?hidden=${!whisper?.downloadError}
            >${whisper?.downloadError ?? ""}</caffold-settings-alert>
            <div class="settings-voice-actions">
              <button
                ${this.hints.button({
                  id: "download-model",
                  label: translate(copy.downloadWhisperModel),
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="button"
                class="settings-button"
                data-action="download-model"
                ?hidden=${!downloadShown}
                ?disabled=${locked}
                @click=${this.downloadModel}
              >${inlineIcon("Download", "", "settings-button-icon")}${translate(copy.download)}</button>
              <button
                ${this.hints.button({
                  id: "cancel-download",
                  label: translate(copy.cancelWhisperDownload),
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="button"
                class="settings-button"
                data-action="cancel-download"
                ?hidden=${!whisper?.downloading}
                ?disabled=${locked}
                @click=${this.removeModel}
              >${inlineIcon("X", "", "settings-button-icon")}${translate(copy.cancelDownload)}</button>
              <button
                ${this.hints.button({
                  id: "remove-model",
                  label: translate(copy.deleteWhisperModel),
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="button"
                class="settings-button"
                data-action="remove-model"
                ?hidden=${!removeShown}
                ?disabled=${locked}
                @click=${this.removeModel}
              >${inlineIcon("Trash2", "", "settings-button-icon")}${translate(copy.deleteModel)}</button>
            </div>
          </section>
          ${VOICE_KEY_PROVIDERS.map((provider) =>
            this.keyProvider(provider, settings, locked),
          )}
          <form
            class="settings-voice-keywords"
            data-voice-form="keywords"
            @submit=${this.saveKeywords}
          >
            <label for="settings-voice-keywords">${translate(copy.keywords)}</label>
            <p id="settings-voice-keywords-note">
              ${translate(copy.namesAndTermsOpenAIGeminiAndGrokShouldListenFor)}
            </p>
            <p
              id="settings-voice-keywords-whisper"
              ?hidden=${!whisperSelected}
            >${translate(copy.whisperDoesNotUseKeywords)}</p>
            <textarea
              ${drawn(this.keywords)}
              ${this.hints.textbox({
                id: "keywords",
                label: translate(copy.focusKeywords),
                action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS,
              })}
              id="settings-voice-keywords"
              name="keywords"
              rows="8"
              autocapitalize="off"
              spellcheck="false"
              aria-describedby=${
                whisperSelected
                  ? "settings-voice-keywords-note settings-voice-keywords-whisper"
                  : "settings-voice-keywords-note"
              }
              ?disabled=${locked}
              @input=${this.startEditing}
            ></textarea>
            <caffold-settings-alert
              class="settings-voice-keywords-message"
              ?hidden=${!keywordsMessage}
            >${keywordsMessage}</caffold-settings-alert>
            <div class="settings-voice-actions">
              <button
                ${this.hints.button({
                  id: "save-keywords",
                  label: translate(copy.saveTheKeywords),
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="submit"
                class="settings-button"
                ?disabled=${locked}
              >${inlineIcon("Save", "", "settings-button-icon")}${translate(copy.saveKeywords)}</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  override updated() {
    const settings = this.snapshot.settings;
    const textarea = this.keywords.value;
    if (!this.editing && settings && textarea) {
      const keywords = settings.keywords.join("\n");
      if (textarea.value !== keywords) {
        textarea.value = keywords;
      }
      syncTextFieldDirection(textarea);
    }
  }

  actionHintScope({
    scopeId = "settings:voice",
    ...pull
  }: ActionHintPull = {}) {
    return this.hints.scope({ ...pull, scopeId });
  }

  scrollSurfaceScope({
    scopeId = "settings:voice",
    label = translate(copy.voiceInputSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private keyProvider(
    provider: VoiceKeyProvider,
    settings: VoiceSettings | null,
    locked: boolean,
  ) {
    const cloud = settings?.[provider] ?? null;
    const saved = Boolean(cloud?.keyConfigured);
    const name = KEY_PROVIDER_NAMES[provider];
    const rows = [
      {
        key: "model",
        label: translate(copy.model),
        value: cloud?.model,
        kind: "code",
      },
      {
        key: "api-key",
        label: translate(copy.aPIKey),
        value: cloud
          ? saved
            ? translate(copy.saved)
            : translate(copy.notSaved)
          : undefined,
      },
    ] as const;
    const placeholder = saved ? translate(copy.enterNewKeyReplaceSavedOne) : "";
    return html`
      <section
        class="settings-voice-provider"
        data-provider=${provider}
        aria-labelledby=${`settings-voice-${provider}-title`}
      >
        <h2 id=${`settings-voice-${provider}-title`}>${name}</h2>
        <caffold-settings-detail-list
          .rows=${rows}
        ></caffold-settings-detail-list>
        <form
          class="settings-voice-key"
          data-key-provider=${provider}
          @submit=${this.saveKey}
        >
          <label for=${`settings-voice-${provider}-key`}>${
            saved ? translate(copy.replaceAPIKey) : translate(copy.aPIKey)
          }</label>
          <div class="settings-voice-key-row">
            <input
              ${drawn(this.keyInputs.of(provider))}
              ${this.hints.textbox({
                id: `key:${provider}`,
                label: translate(copy.focusNameAPIKey, {
                  name: directionalValue(name),
                }),
                action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS,
              })}
              id=${`settings-voice-${provider}-key`}
              name="key"
              type="password"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder=${placeholder}
              ?disabled=${locked}
            >
            <button
              ${this.hints.button({
                id: `save-key:${provider}`,
                label: translate(copy.saveNameAPIKey, {
                  name: directionalValue(name),
                }),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="submit"
              class="settings-button"
              ?disabled=${locked}
            >${inlineIcon("Save", "", "settings-button-icon")}${translate(copy.saveKey)}</button>
            <button
              ${this.hints.button({
                id: `remove-key:${provider}`,
                label: translate(copy.removeNameAPIKey, {
                  name: directionalValue(name),
                }),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              class="settings-button"
              data-action="remove-key"
              data-provider=${provider}
              ?hidden=${!saved}
              ?disabled=${locked}
              @click=${this.removeKey}
            >${inlineIcon("Trash2", "", "settings-button-icon")}${translate(copy.removeKey)}</button>
          </div>
        </form>
      </section>
    `;
  }

  /**
   * Composers stay mounted while Settings is open, so they are told when the
   * values that decide their readiness change and read their own status again.
   */
  private announceReadiness(settings: VoiceSettings | null) {
    if (!settings) return;
    const readiness = voiceReadinessKey(settings);
    if (readiness === this.announcedReadiness) return;
    this.announcedReadiness = readiness;
    window.dispatchEvent(new CustomEvent("caffold:voice-settings-changed"));
  }

  private refresh() {
    void this.lifecycle.refresh();
  }

  private downloadModel() {
    void this.lifecycle.startDownload();
  }

  private removeModel() {
    void this.lifecycle.removeModel();
  }

  private removeKey(event: Event) {
    const provider = (event.currentTarget as HTMLElement).dataset.provider;
    void this.lifecycle.removeKey(provider ?? "");
  }

  // A provider the server refused leaves its radio checked until the next
  // render puts the selected one back.
  private async chooseProvider(event: Event) {
    const choice = event.currentTarget as HTMLInputElement;
    if (!choice.checked) return;
    if (!(await this.lifecycle.selectProvider(choice.value))) {
      this.requestUpdate();
    }
  }

  private async saveKey(event: Event) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const provider = form.dataset.keyProvider ?? "";
    const input = this.keyInputs.get(provider);
    if (!input) return;
    if (await this.lifecycle.storeKey(provider, input.value)) {
      input.value = "";
    }
  }

  private startEditing(event: Event) {
    this.editing = true;
    syncTextFieldDirection(event.currentTarget as HTMLTextAreaElement);
  }

  private async saveKeywords(event: Event) {
    event.preventDefault();
    const textarea = this.keywords.value;
    if (!textarea) return;
    if (await this.lifecycle.saveKeywords(textarea.value.split("\n"))) {
      this.editing = false;
      this.requestUpdate();
    }
  }
}

function whisperStatus(whisper: VoiceSettings["whisper"] | null) {
  if (!whisper) return undefined;
  const size = formatBytes(whisper.bytes);
  if (whisper.downloading) return translate(copy.downloadingSize, { size });
  if (!whisper.installed) return translate(copy.notDownloadedSize, { size });
  return whisper.loaded
    ? translate(copy.loadedInMemory)
    : translate(copy.downloaded);
}

function formatBytes(bytes: number) {
  const gibibyte = 1024 ** 3;
  return bytes >= gibibyte
    ? `${(bytes / gibibyte).toFixed(1)} GB`
    : `${Math.round(bytes / 1024 ** 2)} MB`;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-voice-page": CaffoldSettingsVoicePage;
  }
}
