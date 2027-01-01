import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  directionalValue,
  syncTextFieldDirection,
  message as translate,
} from "#app/localization.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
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
  SettingsProviderChooseDetail,
  SettingsProviderRow,
} from "../components/provider-list.js";
import {
  DECISION_MODEL_PROVIDERS,
  type DecisionModelProvider,
  type DecisionModelSettings,
  DecisionModelSettingsLifecycle,
  type DecisionModelSettingsSnapshot,
} from "./lifecycle.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./page.css.js";

// Jev is TypeSafe's, so its row names who receives the requests.
const PROVIDERS: Readonly<
  Record<DecisionModelProvider, { name: string; detail?: string }>
> = Object.freeze({
  jev: { name: "Jev", detail: "TypeSafe" },
  openai: { name: "OpenAI" },
});

const PROVIDER_DESCRIPTION =
  "settings-decision-model-description settings-decision-model-note";

@customElement("caffold-settings-decision-model-page")
export class CaffoldSettingsDecisionModelPage extends CaffoldElement {
  @state()
  private accessor snapshot: DecisionModelSettingsSnapshot = {
    settings: null,
    fresh: false,
    busy: false,
    retry: false,
    message: "",
    criteriaMessage: "",
    keyMessage: "",
  };

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

  private active = false;
  // A half-written rule is the person's, not the server's. While one is being
  // typed the saved value stops being written back over it.
  private editing = false;
  private announcedOffer = "";
  private readonly lifecycle = new DecisionModelSettingsLifecycle({
    onChange: (snapshot) => {
      this.snapshot = snapshot;
      this.announceOffer(snapshot.settings);
    },
  });

  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly criteria = new DrawnRef<HTMLTextAreaElement>(this);
  private readonly providers = new DrawnRef<CaffoldSettingsProviderList>(this);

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
    this.lifecycle.deactivate();
  }

  override render() {
    const {
      settings,
      fresh,
      busy,
      retry,
      message,
      criteriaMessage,
      keyMessage,
    } = this.snapshot;
    const locked = busy || !fresh || !settings;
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
              <p id="settings-decision-model-description">
                ${translate(copy.modelChosenHereAnswersRoutinePermissionRequestsTaskWhose)}
              </p>
              <p id="settings-decision-model-note">
                ${translate(copy.underThatModeEachRequestSentChosenModelS)}
              </p>
            </div>
            <button
              ${this.hints.button({
                id: "refresh",
                label: translate(copy.retryLoadingDecisionModelSettings),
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
            class="settings-decision-model-message"
            ?hidden=${!message}
          >${message}</caffold-settings-alert>
          <fieldset
            class="settings-decision-model-providers"
            aria-describedby=${PROVIDER_DESCRIPTION}
            aria-busy=${String(busy)}
          >
            <legend class="sr-only">${translate(copy.approvalModel)}</legend>
            <caffold-settings-provider-list
              ${drawn(this.providers)}
              .rows=${this.providerRows(settings)}
              .chosen=${settings?.selected ?? ""}
              .locked=${locked}
              .busy=${busy}
              .keyFailure=${keyMessage}
              @caffold:settings-provider-choose=${this.chooseProvider}
              @caffold:settings-key-save=${this.saveKey}
              @caffold:settings-key-remove=${this.removeKey}
              @caffold:settings-key-close=${this.dismissKeyFailure}
            ></caffold-settings-provider-list>
          </fieldset>
          <form
            class="settings-decision-model-criteria"
            data-decision-model-form="criteria"
            @submit=${this.saveCriteria}
          >
            <label for="settings-decision-model-criteria">${translate(copy.extraRules)}</label>
            <p id="settings-decision-model-criteria-note">
              ${translate(copy.optionalChosenModelAlreadyJudgesStandardCodingAgentS)}
            </p>
            <textarea
              ${drawn(this.criteria)}
              ${this.hints.textbox({
                id: "criteria",
                label: translate(copy.focusExtraRules),
                action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS,
              })}
              id="settings-decision-model-criteria"
              name="criteria"
              rows="8"
              spellcheck="false"
              aria-describedby="settings-decision-model-criteria-note"
              ?disabled=${locked}
              @input=${this.startEditing}
            ></textarea>
            <caffold-settings-alert
              class="settings-decision-model-criteria-message"
              ?hidden=${!criteriaMessage}
            >${criteriaMessage}</caffold-settings-alert>
            <div class="settings-decision-model-actions">
              <button
                ${this.hints.button({
                  id: "save-criteria",
                  label: translate(copy.saveExtraRules),
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="submit"
                class="settings-button"
                ?disabled=${locked}
              >${inlineIcon("Save", "", "settings-button-icon")}${translate(copy.saveExtraRules2)}</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  override updated() {
    const settings = this.snapshot.settings;
    const textarea = this.criteria.value;
    if (!this.editing && settings && textarea) {
      if (textarea.value !== settings.criteria) {
        textarea.value = settings.criteria;
      }
      syncTextFieldDirection(textarea);
    }
  }

  actionHintScope({
    scopeId = "settings:decision-model",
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
    return this.providers.value?.keyboardNavigationContexts() ?? [];
  }

  scrollSurfaceScope({
    scopeId = "settings:decision-model",
    label = translate(copy.decisionModelSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private providerRows(
    settings: DecisionModelSettings | null,
  ): SettingsProviderRow[] {
    return DECISION_MODEL_PROVIDERS.map((provider) => ({
      id: provider,
      ...PROVIDERS[provider],
      chooseLabel: translate(copy.useLabelForPermissionDecisions, {
        label: directionalValue(PROVIDERS[provider].name),
      }),
      key: {
        saved: settings?.[provider].keyConfigured,
        notes: [translate(copy.keyIsUsedOnlyForApprovalModel)],
        removalNote: translate(copy.approvalModelStopsUntilNewKey),
      },
    }));
  }

  /**
   * Composers stay mounted while Settings is open, and the mode they offer
   * names the chosen model and is withheld until it has a key. They are told
   * when either changes so they ask for their list again instead of going on
   * offering the mode as it was.
   */
  private announceOffer(settings: DecisionModelSettings | null) {
    if (!settings) return;
    const offer = `${settings.selected}:${settings[settings.selected].keyConfigured}`;
    if (offer === this.announcedOffer) return;
    this.announcedOffer = offer;
    window.dispatchEvent(
      new CustomEvent("caffold:decision-model-settings-changed"),
    );
  }

  private refresh() {
    void this.lifecycle.refresh();
  }

  private chooseProvider({
    detail,
  }: CustomEvent<SettingsProviderChooseDetail>) {
    void this.lifecycle.selectProvider(detail.provider);
  }

  // A key that was saved and could not be used keeps the dialog open, its
  // field empty for another.
  private async saveKey({
    detail: { provider },
  }: CustomEvent<SettingsKeySaveDetail>) {
    const key = this.providers.value?.typedKey ?? "";
    if (!(await this.lifecycle.storeKey(provider, key))) return;

    if (this.snapshot.keyMessage) {
      this.providers.value?.clearTypedKey();
    } else {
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

  private async saveCriteria(event: Event) {
    event.preventDefault();
    const textarea = this.criteria.value;
    if (!textarea) return;
    if (await this.lifecycle.saveCriteria(textarea.value)) {
      this.editing = false;
      this.requestUpdate();
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-decision-model-page": CaffoldSettingsDecisionModelPage;
  }
}
