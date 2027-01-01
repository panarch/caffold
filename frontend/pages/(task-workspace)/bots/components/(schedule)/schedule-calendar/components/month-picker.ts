import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { forDisplayLocale, message } from "#app/localization.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import { monthOf } from "../month.js";
import { copy } from "./month-picker.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import styles from "./month-picker.css.js";

export const monthTitle = forDisplayLocale(
  (locale) =>
    new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" }),
);
const monthName = forDisplayLocale(
  (locale) => new Intl.DateTimeFormat(locale, { month: "short" }),
);
const yearName = forDisplayLocale(
  (locale) => new Intl.DateTimeFormat(locale, { year: "numeric" }),
);

/**
 * The title of the month on screen, which opens a year of months to go to and
 * the way back to today.
 */
@customElement("caffold-month-picker")
export class CaffoldMonthPicker extends CaffoldElement {
  static override styles = [scopedStyle(actionIcon, ".icon"), styles];

  @property({ attribute: false }) accessor month = monthOf(new Date());
  @property({ attribute: false }) accessor loading = false;
  // The year whose months are offered.
  @state() private accessor year = this.month.getFullYear();

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly panel = new DrawnRef<HTMLElement>(this);

  override disconnectedCallback() {
    this.close();
    super.disconnectedCallback();
  }

  close() {
    if (this.panel.value?.matches(":popover-open"))
      this.panel.value.hidePopover();
  }

  actionHintScope(pull: ActionHintPull) {
    return this.hints.scope(pull);
  }

  keyboardNavigationContexts() {
    return this.keyboard.contexts({
      actionHints: (pull) => this.hints.scope(pull),
    });
  }

  override render() {
    const title = monthTitle().format(this.month);
    const label = message(copy.label);
    const previous = message(copy.previousYear);
    const next = message(copy.nextYear);
    const today = message(copy.today);
    const thisMonth = monthOf(new Date()).getTime();
    const months = Array.from(
      { length: 12 },
      (_, i) => new Date(this.year, i, 1),
    );

    return html`
      <h3 aria-live="polite" ?data-loading=${this.loading}>
        <button
          ${this.hints.button({
            id: "month-picker",
            label,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          type="button"
          class="trigger"
          popovertarget="months"
        >
          <span class="title">
            <span class="words">${title}</span>
            ${this.loading ? html`<caffold-loading-text aria-hidden="true">${title}</caffold-loading-text>` : nothing}
          </span>
          ${inlineIcon("ChevronDown", "", "icon")}
        </button>
      </h3>
      <div
        ${drawn(this.panel)}
        ${this.keyboard.popover({ id: "month-picker", label, sessionBound: true })}
        class="panel"
        id="months"
        popover="auto"
        role="group"
        aria-label=${label}
        @beforetoggle=${this.toggle}
        @caffold:keyboard-session-dismiss=${this.close}
      >
        <div class="year">
          <button
            ${this.hints.button({
              id: "previous-year",
              label: previous,
              action: ACTION_HINT_ACTION.PAGE,
            })}
            type="button"
            aria-label=${previous}
            title=${previous}
            @click=${() => {
              this.year -= 1;
            }}
          >${inlineIcon("ChevronLeft", "", "icon")}</button>
          <span aria-live="polite">${yearName().format(months[0])}</span>
          <button
            ${this.hints.button({
              id: "next-year",
              label: next,
              action: ACTION_HINT_ACTION.PAGE,
            })}
            type="button"
            aria-label=${next}
            title=${next}
            @click=${() => {
              this.year += 1;
            }}
          >${inlineIcon("ChevronRight", "", "icon")}</button>
        </div>
        <div class="months">
          ${months.map((month) => {
            const name = monthTitle().format(month);
            return html`<button
              ${this.hints.button({
                id: `month:${month.getMonth()}`,
                label: name,
                action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              })}
              type="button"
              aria-label=${name}
              aria-pressed=${String(month.getTime() === this.month.getTime())}
              aria-current=${month.getTime() === thisMonth ? "date" : nothing}
              @click=${() => this.choose(month)}
            >${monthName().format(month)}</button>`;
          })}
        </div>
        <div class="foot">
          <button
            ${this.hints.button({
              id: "today",
              label: today,
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            })}
            type="button"
            class="today"
            @click=${this.showToday}
          >${inlineIcon("CalendarDays", "", "icon")}${today}</button>
        </div>
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </div>
    `;
  }

  private toggle(event: ToggleEvent) {
    returnPopoverFocus(event);
    if (event.newState !== "open") return;

    this.year = this.month.getFullYear();
    // The current month may have turned since the last draw.
    this.requestUpdate();
  }

  private choose(month: Date) {
    this.close();
    this.dispatchEvent(
      new CustomEvent<Date>("caffold:month-choice", { detail: month }),
    );
  }

  private showToday() {
    this.close();
    this.dispatchEvent(new Event("caffold:show-today"));
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:month-choice": CustomEvent<Date>;
  }

  interface HTMLElementTagNameMap {
    "caffold-month-picker": CaffoldMonthPicker;
  }
}
