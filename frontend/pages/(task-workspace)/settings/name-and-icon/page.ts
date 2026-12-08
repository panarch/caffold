import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  syncTextFieldDirection,
  message as translate,
} from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { serverIconUrl } from "#app/server-identity.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import {
  ServerSettingsLifecycle,
  type ServerSettingsSnapshot,
} from "./lifecycle.js";
import { copy } from "./page.locale.js";
import "../components/alert.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./page.css.js";

const iconNames = {
  default: copy.iconDefault,
  red: copy.iconRed,
  orange: copy.iconOrange,
  gold: copy.iconGold,
  lime: copy.iconLime,
  green: copy.iconGreen,
  teal: copy.iconTeal,
  sky: copy.iconSky,
  blue: copy.iconBlue,
  violet: copy.iconViolet,
  purple: copy.iconPurple,
  pink: copy.iconPink,
} as const;

@customElement("caffold-settings-name-and-icon-page")
export class CaffoldSettingsNameAndIconPage extends CaffoldElement {
  @state()
  private accessor snapshot: ServerSettingsSnapshot = {
    settings: null,
    ready: false,
    busy: false,
    retry: false,
    message: "",
  };
  // The name as typed and not yet saved. While there is none, the field shows
  // the saved name.
  @state()
  private accessor draft: string | null = null;

  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

  private readonly iconsReady = () => this.requestUpdate();

  private active = false;
  private readonly lifecycle = new ServerSettingsLifecycle({
    onChange: (snapshot) => {
      this.snapshot = snapshot;
    },
  });
  private readonly hints: ActionHints = new ActionHints(this, {
    clipRoots: () => [this, this.scrollport.value],
  });
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);
  private readonly nameInput = new DrawnRef<HTMLInputElement>(this);
  private readonly iconLabels = new DrawnRefs<HTMLLabelElement>(this);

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
    this.draft = null;
    this.lifecycle.deactivate();
  }

  override render() {
    const { settings, ready, busy, retry, message } = this.snapshot;
    const name = this.draft ?? settings?.name ?? "";
    const typed = name.trim();
    const changed =
      this.draft !== null && typed !== "" && typed !== settings?.name;
    return html`
      <div
        ${drawn(this.scrollport)}
        ${this.surfaces.surface({
          id: "scroll",
          clipRoots: () => [this, this.scrollport.value],
        })}
        class="settings-content-scroll"
      >
        <div class="settings-content-section" aria-busy=${String(busy)}>
          <header>
            <div>
              <p>
                ${translate(copy.nameHostAndChooseIconBrowserTabsInstalledApps)}
              </p>
              <p>
                ${translate(copy.appsInstalledEarlierKeepNameAndIconTheyWere)}
              </p>
            </div>
            <button
              ${this.hints.button({
                id: "retry",
                label: translate(copy.retryLoadingNameAndIcon),
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              class="settings-button"
              data-action="retry"
              ?hidden=${!retry}
              @click=${() => this.lifecycle.retry()}
            >${inlineIcon("RefreshCw", "", "settings-button-icon")}${translate(copy.retry)}</button>
          </header>
          <caffold-settings-alert
            class="settings-name-and-icon-message"
            ?hidden=${!message}
          >${message}</caffold-settings-alert>
          <form class="settings-field" @submit=${this.saveName}>
            <label
              class="settings-field-label"
              for="settings-server-name"
            >${translate(copy.name)}</label>
            <div class="settings-name-control">
              <input
                ${drawn(this.nameInput)}
                ${this.hints.textbox({
                  id: "name",
                  label: translate(copy.focusName),
                  action: ACTION_HINT_ACTION.CONTROL_TEXTBOX_FOCUS,
                })}
                id="settings-server-name"
                name="name"
                autocomplete="off"
                spellcheck="false"
                .value=${live(name)}
                ?disabled=${!ready}
                @input=${(event: Event) => {
                  this.draft = (event.target as HTMLInputElement).value;
                }}
              >
              <button
                ${this.hints.button({
                  id: "save-name",
                  label: translate(copy.saveName),
                  action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
                })}
                type="submit"
                class="settings-button"
                data-action="save-name"
                ?disabled=${!ready || !changed}
              >${inlineIcon("Save", "", "settings-button-icon")}${translate(copy.save)}</button>
            </div>
          </form>
          <div class="settings-field">
            <span
              class="settings-field-label"
              id="settings-server-icon-label"
            >${translate(copy.icon)}</span>
            <fieldset
              class="settings-icon-choices"
              aria-labelledby="settings-server-icon-label"
            >
              <legend class="sr-only">${translate(copy.icon)}</legend>
              ${(settings?.icons ?? []).map((icon) => {
                const iconName = Object.hasOwn(iconNames, icon.id)
                  ? translate(iconNames[icon.id as keyof typeof iconNames])
                  : icon.label;
                return html`
                  <label
                    ${drawn(this.iconLabels.of(icon.id))}
                    title=${iconName}
                  >
                    <input
                      ${this.hints.radio({
                        id: `icon:${icon.id}`,
                        label: translate(copy.useLabelIcon, {
                          label: iconName,
                        }),
                        action: ACTION_HINT_ACTION.CONTROL_RADIO_SELECT,
                        when: icon.id !== settings?.icon,
                        anchor: () => this.iconLabels.get(icon.id),
                      })}
                      type="radio"
                      name="server-icon"
                      value=${icon.id}
                      aria-label=${iconName}
                      .checked=${live(icon.id === settings?.icon)}
                      ?disabled=${!ready}
                      @change=${this.chooseIcon}
                    >
                    <img src=${serverIconUrl(icon.id, "icon-192.png")} alt="">
                  </label>
                `;
              })}
            </fieldset>
          </div>
        </div>
      </div>
    `;
  }

  override updated() {
    const input = this.nameInput.value;
    if (input) syncTextFieldDirection(input);
  }

  actionHintScope({
    scopeId = "settings:name-and-icon",
    ...pull
  }: ActionHintPull = {}) {
    return this.hints.scope({ ...pull, scopeId });
  }

  scrollSurfaceScope({
    scopeId = "settings:name-and-icon",
    label = translate(copy.nameAndIconSettings),
    ...pull
  }: ScrollSurfacePull = {}) {
    return this.surfaces.scope({ ...pull, scopeId, label });
  }

  // An icon the server did not save leaves its radio checked until the next
  // render puts the saved one back.
  private async chooseIcon(event: Event) {
    const choice = event.currentTarget as HTMLInputElement;
    if (!choice.checked) return;
    if (!(await this.lifecycle.saveIcon(choice.value))) {
      this.requestUpdate();
    }
  }

  private async saveName(event: Event) {
    event.preventDefault();
    const name = this.draft?.trim();
    if (!name || name === this.snapshot.settings?.name) return;
    if (await this.lifecycle.saveName(name)) {
      this.draft = null;
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-name-and-icon-page": CaffoldSettingsNameAndIconPage;
  }
}
