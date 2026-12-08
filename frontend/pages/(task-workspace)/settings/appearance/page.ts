import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import type { SettingsChangeDetail } from "#app/settings.js";
import {
  APPEARANCE_RANGE_SETTINGS,
  type AppearanceRangeName,
  type AppearanceRangeSetting,
  DEFAULT_APPEARANCE_SETTINGS,
  getSettings,
  resetAppearanceRangeSetting,
  resetAppearanceSettings,
  type Settings,
  setAppearanceRangeSetting,
  setThemeMode,
  THEME_MODES,
} from "#app/settings.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./page.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./page.css.js";

const SETTING_DESCRIPTIONS: Readonly<Record<AppearanceRangeName, string>> =
  Object.freeze({
    get interfaceScalePercent() {
      return message(copy.makesControlsIconsSpacingAndInterfaceTextLargerOr);
    },
    get conversationTextPx() {
      return message(copy.changesSizeTaskConversationsAndLongFormReviews);
    },
    get codeTextPx() {
      return message(copy.changesSizeCodeDiffsAndCommandOutput);
    },
  });

const INTERFACE_GROUP =
  "settings-appearance-group settings-range-group settings-interface-group";

const RANGES = Object.keys(APPEARANCE_RANGE_SETTINGS) as AppearanceRangeName[];

// The controls stay in place while settings change, so a range being dragged
// keeps its element and focus while its value and preview follow it.
@customElement("caffold-settings-appearance-page")
export class CaffoldSettingsAppearancePage extends CaffoldElement {
  @state()
  private accessor settings: Settings = getSettings();

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    scopedStyle(compactIconButton, ".settings-inline-reset"),
    styles,
  ];

  private readonly settingsChanged = (
    event: CustomEvent<SettingsChangeDetail>,
  ) => {
    this.settings = event.detail?.settings ?? getSettings();
  };
  private readonly iconsReady = () => this.requestUpdate();
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly themeLabels = new DrawnRefs<HTMLLabelElement>(this);

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:settings-change", this.settingsChanged);
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    this.settings = getSettings();
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:settings-change", this.settingsChanged);
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
  }

  prepareRoute() {
    this.settings = getSettings();
  }

  override render() {
    const settings = this.settings;
    const allDefault =
      settings.themeMode === DEFAULT_APPEARANCE_SETTINGS.themeMode &&
      RANGES.every(
        (name) => settings[name] === DEFAULT_APPEARANCE_SETTINGS[name],
      );
    const resetAllIcon = inlineIcon("RotateCcw", "", "settings-button-icon");
    return html`
      <div
        ${drawn(this.scrollport)}
        ${this.surfaces.surface({
          id: "scroll",
          clipRoots: () => [this, this.scrollport.value],
        })}
        class="settings-scroll"
      >
        <div class="settings-section">
          <header>
            <p>${message(copy.chooseCaffoldSThemeThenAdjustInterfaceAndText)}</p>
            <button
              ${this.hints.button({
                id: "reset-all",
                label: message(copy.resetAll),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              class="settings-button settings-reset-all"
              data-action="reset-appearance"
              ?disabled=${allDefault}
              @click=${resetAppearanceSettings}
            >
              <span data-settings-icon="reset-all">${resetAllIcon}</span>
              <span>${message(copy.resetAll)}</span>
            </button>
          </header>
          ${this.themeSetting()}
          <div class=${INTERFACE_GROUP}>
            ${this.rangeField("interfaceScalePercent")}
          </div>
          ${this.textSettings()}
        </div>
      </div>
    `;
  }

  actionHintScope({
    scopeId = "settings:appearance",
    ...pull
  }: ActionHintPull = {}) {
    return this.hints.scope({ ...pull, scopeId });
  }

  scrollSurfaceScope({
    scopeId = "settings:appearance",
    label = message(copy.appearanceSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  private themeSetting() {
    const themeMode = this.settings.themeMode;
    const options = Object.values(THEME_MODES).map(
      (theme) => html`
        <label ${drawn(this.themeLabels.of(theme.id))}>
          <input
            ${this.hints.radio({
              id: `theme:${theme.id}`,
              label: message(copy.useLabelTheme, { label: theme.label }),
              action: ACTION_HINT_ACTION.CONTROL_RADIO_SELECT,
              when: theme.id !== themeMode,
              anchor: () => this.themeLabels.get(theme.id),
            })}
            type="radio"
            name="settings-theme"
            value=${theme.id}
            data-theme-setting
            .checked=${theme.id === themeMode}
            @change=${() => setThemeMode(theme.id)}
          >
          <span>${theme.label}</span>
        </label>
      `,
    );
    return html`
      <div class="settings-appearance-group settings-theme-group">
        <div class="settings-field">
          <div class="settings-field-copy">
            <span
              class="settings-field-label"
              id="settings-theme-label"
            >${message(copy.theme)}</span>
            <span id="settings-theme-description">
              ${message(copy.useYourSystemSettingOrAlwaysUseLightOr)}
            </span>
          </div>
          <div class="settings-theme-control">
            <fieldset
              aria-labelledby="settings-theme-label"
              aria-describedby="settings-theme-description"
            >
              <legend class="sr-only">${message(copy.theme)}</legend>
              ${options}
            </fieldset>
            ${resetAction(this.hints, {
              id: "reset-theme",
              action: "reset-theme",
              label: message(copy.resetTheme),
              isDefault: themeMode === DEFAULT_APPEARANCE_SETTINGS.themeMode,
              reset: () => setThemeMode(DEFAULT_APPEARANCE_SETTINGS.themeMode),
            })}
          </div>
        </div>
      </div>
    `;
  }

  private textSettings() {
    return html`
      <div class="settings-appearance-group settings-text-group">
        ${this.rangeField("conversationTextPx")}
        ${this.rangeField("codeTextPx")}
        <div class="settings-preview-field">
          <div
            class="settings-text-preview"
            aria-label=${message(copy.conversationAndCodePreview)}
          >
            <div class="settings-conversation-preview">
              <div
                class="settings-conversation-message"
                data-message-role="user"
              >
                <time>10:42</time>
                <p>${message(copy.exampleReviewRequest)}</p>
              </div>
              <div
                class="settings-conversation-message"
                data-message-role="assistant"
              >
                <time>10:43</time>
                <h3>${message(copy.reviewComplete)}</h3>
                <p>${message(copy.changedBehaviorCoveredByFocusedTest)}</p>
              </div>
            </div>
            <div class="settings-code-preview">
              <span class="settings-code-preview-line-number">12</span>
              <code><span>const</span> size = "readable";</code>
              <span class="settings-code-preview-line-number">13</span>
              <code>render(size);</code>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private rangeField(name: AppearanceRangeName) {
    const definition: AppearanceRangeSetting = APPEARANCE_RANGE_SETTINGS[name];
    const id = `settings-${toKebabCase(name)}`;
    const descriptionId = `${id}-description`;
    const value = this.settings[name];
    const valueText = `${value}${definition.suffix}`;
    return html`
      <div class="settings-field">
        <div class="settings-field-copy">
          <label for=${id}>${definition.label}</label>
          <span id=${descriptionId}>${SETTING_DESCRIPTIONS[name]}</span>
        </div>
        <div class="settings-range-control">
          <input
            ${this.hints.range({
              id: `range:${name}`,
              label: message(copy.adjustLabelValueText, {
                label: definition.label,
                valueText,
              }),
              action: ACTION_HINT_ACTION.CONTROL_RANGE_FOCUS,
            })}
            id=${id}
            type="range"
            min=${definition.min}
            max=${definition.max}
            step=${definition.step}
            .value=${`${value}`}
            data-setting=${name}
            aria-describedby=${descriptionId}
            aria-valuetext=${valueText}
            @input=${(event: Event) =>
              setAppearanceRangeSetting(
                name,
                (event.target as HTMLInputElement).valueAsNumber,
              )}
          >
          <output
            for=${id}
            data-setting-value=${name}
            .value=${valueText}
          ></output>
          ${resetAction(this.hints, {
            id: `reset-setting:${name}`,
            action: "reset-setting",
            label: message(copy.resetSetting, {
              setting: definition.label.toLowerCase(),
            }),
            setting: name,
            isDefault: value === definition.defaultValue,
            reset: () => resetAppearanceRangeSetting(name),
          })}
        </div>
      </div>
    `;
  }
}

function resetAction(
  hints: ActionHints,
  {
    id,
    action,
    label,
    setting,
    isDefault,
    reset,
  }: {
    id: string;
    action: string;
    label: string;
    setting?: string;
    isDefault: boolean;
    reset: () => unknown;
  },
) {
  return html`
    <span class="settings-reset-slot">
      <button
        ${hints.button({
          id,
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        })}
        type="button"
        class="settings-inline-reset"
        data-action=${action}
        data-reset-label=${label}
        title=${label}
        data-setting=${setting ?? nothing}
        ?disabled=${isDefault}
        ?hidden=${isDefault}
        @click=${reset}
      >
        ${inlineIcon("RotateCcw", label, "settings-button-icon")}
      </button>
    </span>
  `;
}

function toKebabCase(value: string) {
  return value.replace(/[A-Z]/g, (character) => `-${character.toLowerCase()}`);
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-appearance-page": CaffoldSettingsAppearancePage;
  }
}
