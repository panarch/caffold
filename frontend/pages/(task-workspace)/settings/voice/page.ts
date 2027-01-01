import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import {
  directionalValue,
  syncTextFieldDirection,
  message as translate,
} from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { copy } from "./page.locale.js";
import "../components/alert.js";
import "../components/provider-list.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";
import type {
  CaffoldSettingsProviderList,
  SettingsKeyRemoveDetail,
  SettingsKeySaveDetail,
  SettingsProviderActionDetail,
  SettingsProviderChooseDetail,
  SettingsProviderRow,
  SettingsProviderSetup,
} from "../components/provider-list.js";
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
    keyMessage: "",
  };

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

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
  private readonly dialogHints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly providers = new DrawnRef<CaffoldSettingsProviderList>(this);
  private readonly deleteDialog = new DrawnRef<CaffoldFormDialog>(this);
  private readonly keywords = new DrawnRef<HTMLTextAreaElement>(this);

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
    this.providers.value?.closeKeyDialog({ focusOpener: false });
    this.deleteDialog.value?.close(undefined, { focusOpener: false });
    this.lifecycle.deactivate();
  }

  override render() {
    const {
      settings,
      fresh,
      busy,
      retry,
      message,
      keywordsMessage,
      keyMessage,
    } = this.snapshot;
    const locked = busy || !fresh || !settings;
    const whisper = settings?.whisper ?? null;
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
            class="settings-voice-providers"
            aria-describedby=${PROVIDER_DESCRIPTION}
            aria-busy=${String(busy)}
          >
            <legend class="sr-only">${translate(copy.speechTextProvider)}</legend>
            <caffold-settings-provider-list
              ${drawn(this.providers)}
              .rows=${this.providerRows(settings)}
              .chosen=${settings?.selected ?? ""}
              .locked=${locked}
              .busy=${busy}
              .keyFailure=${keyMessage}
              @caffold:settings-provider-choose=${this.chooseProvider}
              @caffold:settings-provider-action=${this.manageModel}
              @caffold:settings-key-save=${this.saveKey}
              @caffold:settings-key-remove=${this.removeKey}
              @caffold:settings-key-close=${this.dismissKeyFailure}
            ></caffold-settings-provider-list>
          </fieldset>
          <caffold-settings-alert
            class="settings-voice-download-error"
            ?hidden=${!whisper?.downloadError}
          >${whisper?.downloadError ?? ""}</caffold-settings-alert>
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

      ${this.modelDeleteDialog(whisper)}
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
    return mergeActionHintScopes(
      this.hints.scope({ ...pull, scopeId }),
      this.providers.value?.actionHintScope({
        ...pull,
        scopeId,
        clipRoots: [
          this,
          this.scrollport.value as HTMLDivElement,
          ...(pull.clipRoots ?? []),
        ],
      }),
    );
  }

  keyboardNavigationContexts() {
    return mergeKeyboardNavigationContexts(
      this.providers.value?.keyboardNavigationContexts(),
      this.deleteDialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.dialogHints.scope(pull),
      }),
    );
  }

  scrollSurfaceScope({
    scopeId = "settings:voice",
    label = translate(copy.voiceInputSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private providerRows(settings: VoiceSettings | null): SettingsProviderRow[] {
    const chooseLabel = (label: string) =>
      translate(copy.useLabelForVoiceInput, { label: directionalValue(label) });

    return [
      {
        id: "whisper",
        name: "Whisper",
        detail: settings?.whisper.model,
        chooseLabel: chooseLabel("Whisper"),
        setup: settings ? whisperSetup(settings) : undefined,
      },
      ...VOICE_KEY_PROVIDERS.map((provider) => ({
        id: provider,
        name: KEY_PROVIDER_NAMES[provider],
        detail: settings?.[provider].model,
        chooseLabel: chooseLabel(KEY_PROVIDER_NAMES[provider]),
        key: {
          saved: settings?.[provider].keyConfigured,
          notes: [translate(copy.keyIsUsedOnlyForVoiceInput)],
          removalNote: translate(copy.voiceInputStopsUntilNewKey),
        },
      })),
    ];
  }

  private modelDeleteDialog(whisper: VoiceSettings["whisper"] | null) {
    const cancel = translate(copy.cancel);
    const remove = translate(copy.deleteModel);
    const size = directionalValue(formatBytes(whisper?.bytes ?? 0), "ltr");

    return html`
      <caffold-form-dialog
        ${drawn(this.deleteDialog)}
        danger
        .heading=${translate(copy.deleteWhisperModel)}
        .keyboardId=${"settings-voice-delete-model"}
        @close=${this.deleteModel}
      >
        <p slot="description">
          ${translate(copy.usingItAgainDownloadsSize, { size })}
        </p>
        <button
          slot="actions"
          type="button"
          class="settings-button"
          value="cancel"
          ${this.dialogHints.button({
            id: "cancel",
            label: cancel,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
        >${inlineIcon("X", "", "settings-button-icon")}${cancel}</button>
        <button
          slot="actions"
          type="button"
          class="settings-button"
          data-emphasis="danger"
          value="delete"
          ${this.dialogHints.button({
            id: "delete",
            label: remove,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
        >${inlineIcon("Trash2", "", "settings-button-icon")}${remove}</button>
      </caffold-form-dialog>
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

  private chooseProvider({
    detail,
  }: CustomEvent<SettingsProviderChooseDetail>) {
    void this.lifecycle.selectProvider(detail.provider);
  }

  // Whisper is the one provider here whose button is not about a key.
  private manageModel({
    detail: { opener },
  }: CustomEvent<SettingsProviderActionDetail>) {
    const whisper = this.snapshot.settings?.whisper;
    if (whisper?.downloading) {
      void this.lifecycle.removeModel();
    } else if (whisper?.installed) {
      this.deleteDialog.value?.show({ opener });
    } else {
      void this.lifecycle.startDownload();
    }
  }

  private deleteModel() {
    if (this.deleteDialog.value?.returnValue !== "delete") return;
    void this.lifecycle.removeModel();
  }

  private async saveKey({
    detail: { provider },
  }: CustomEvent<SettingsKeySaveDetail>) {
    const key = this.providers.value?.typedKey ?? "";
    if (await this.lifecycle.storeKey(provider, key)) {
      this.providers.value?.closeKeyDialog();
    }
  }

  private async removeKey({
    detail: { provider },
  }: CustomEvent<SettingsKeyRemoveDetail>) {
    if (await this.lifecycle.removeKey(provider)) {
      this.providers.value?.closeKeyDialog();
    }
  }

  private dismissKeyFailure() {
    this.lifecycle.dismissKeyFailure();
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

// Whisper needs its model on the host rather than a key.
function whisperSetup({
  selected,
  whisper,
}: VoiceSettings): SettingsProviderSetup {
  const size = directionalValue(formatBytes(whisper.bytes), "ltr");

  if (whisper.downloading) {
    return {
      status: translate(copy.downloadingSize, { size }),
      action: translate(copy.cancelDownload),
      icon: "X",
    };
  }

  if (whisper.installed) {
    return {
      status: translate(copy.downloaded),
      action: translate(copy.deleteModel),
      icon: "Trash2",
    };
  }

  return {
    status: translate(copy.notDownloadedSize, { size }),
    needed: selected === "whisper",
    action: translate(copy.download),
    icon: "Download",
  };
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
