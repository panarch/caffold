import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { ScheduleRun } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./run-outcome.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import styles from "./run-outcome.css.js";

const icons = {
  accepted: "CircleCheck",
  rejected: "CircleAlert",
  unconfirmed: "CircleDashed",
};

/** Whether the bot took a scheduled prompt, or how many it did not take. */
@customElement("caffold-run-outcome")
export class CaffoldRunOutcome extends CaffoldElement {
  static override styles = [scopedStyle(actionIcon, ".icon"), styles];

  @property({ reflect: true }) accessor result: ScheduleRun["result"] =
    "accepted";
  // How many runs ended this way, where one row stands for several.
  @property({ attribute: false }) accessor count: number | undefined;

  override render() {
    const { result, count } = this;
    const text =
      count && result !== "accepted"
        ? message(copy[`${result}Count`], { count })
        : message(copy[result]);
    return html`${inlineIcon(icons[result], "", "icon")}${text}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-run-outcome": CaffoldRunOutcome;
  }
}
