import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  confirmedHostLocale,
  hostLocaleChanges,
  hostLocaleStatus,
  refreshHostLocale,
  saveHostLocale,
} from "#app/host-locale.js";
import {
  type DisplayLocale,
  displayLanguages,
  displayLocale,
  isDisplayLocale,
  message,
} from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import "../components/alert.js";
import { settingsSectionTitle } from "../sections.js";
import { copy } from "./page.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./page.css.js";

@customElement("caffold-settings-display-language-page")
export class CaffoldSettingsDisplayLanguagePage extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];

  private readonly iconsReady = () => this.requestUpdate();
  @state() private accessor pendingLocale: DisplayLocale | null = null;
  @state() private accessor saveFailed = false;
  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly statusChanged = () => this.requestUpdate();

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
    hostLocaleChanges.addEventListener("change", this.statusChanged);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
    hostLocaleChanges.removeEventListener("change", this.statusChanged);
  }

  override render() {
    const status = hostLocaleStatus();
    return html`<div class="language-scroll" ${this.surfaces.surface({ id: "scroll" })}><section>
      <header><p id="language-description">${message(copy.description)}</p></header>
      ${this.saveFailed ? html`<caffold-settings-alert>${message(copy.saveFailed)}</caffold-settings-alert>` : nothing}
      ${
        status === "unavailable"
          ? html`<div class="language-unavailable">
          <caffold-settings-alert>${message(copy.unavailable)}</caffold-settings-alert>
          <button type="button" ${this.hints.button({ id: "retry", label: message(copy.retry), action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
            @click=${refreshHostLocale} class="settings-button">${inlineIcon("RefreshCw", "", "settings-button-icon")}${message(copy.retry)}</button>
        </div>`
          : nothing
      }
      <fieldset aria-describedby="language-description" ?disabled=${this.pendingLocale !== null || status !== "ready"}>
        <legend class="sr-only">${settingsSectionTitle("display-language")}</legend>
        ${Object.entries(displayLanguages).map(
          ([id, name]) => html`<label>
          <input ${this.hints.radio({
            id: `language:${id}`,
            label: name,
            action: ACTION_HINT_ACTION.CONTROL_RADIO_SELECT,
            when:
              status === "ready" &&
              this.pendingLocale === null &&
              id !== displayLocale(),
          })} type="radio" name="display-language" .value=${id}
            .checked=${live(id === (this.pendingLocale ?? confirmedHostLocale()))}
            @change=${this.change}>
          <span lang=${id}>${name}</span>
        </label>`,
        )}
      </fieldset>
    </section></div>`;
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  scrollSurfaceScope(pull: ScrollSurfacePull = {}) {
    return this.surfaces.scope(pull);
  }

  private async change(event: Event) {
    const id = (event.currentTarget as HTMLInputElement).value;
    if (this.pendingLocale || !isDisplayLocale(id)) return;
    this.pendingLocale = id;
    this.saveFailed = false;
    try {
      await saveHostLocale(id);
    } catch {
      this.saveFailed = true;
    } finally {
      this.pendingLocale = null;
    }
  }
}
