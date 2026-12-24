import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { message } from "#app/localization.js";
import { type ActionHintPull, ActionHints } from "../action-hints.js";
import { CaffoldElement } from "../caffold-element.js";
import { inlineIcon } from "./icons.js";
import { copy } from "./segmented-control.locale.js";

import styles from "./segmented-control.css.js";

export interface SegmentedControlIntentDetail {
  value: string;
}

export interface SegmentedChoice {
  value: string;
  label: string;
  // The Lucide icon drawn before the label, and alone where the placement
  // hides labels.
  icon: string;
  title: string;
}

interface SegmentedSnapshot {
  label: string;
  selected: string;
  choices: SegmentedChoice[];
  // What an Action Hint for a choice says before its label.
  actionVerb: string;
}

/**
 * One choice out of a few, drawn side by side. A child whose `slot` is a
 * choice's value is drawn after that choice's label and describes it.
 */
@customElement("caffold-segmented-control")
export class CaffoldSegmentedControl extends CaffoldElement {
  static override styles = styles;

  // An equivalent snapshot leaves the control as it is.
  @state({
    hasChanged: (next: unknown, previous: unknown) =>
      JSON.stringify(next) !== JSON.stringify(previous),
  })
  private accessor snapshot: SegmentedSnapshot = {
    get label() {
      return message(copy.options);
    },
    selected: "",
    choices: [],
    get actionVerb() {
      return message(copy.select);
    },
  };

  private readonly hints = new ActionHints(this);

  override render() {
    const { selected, choices, actionVerb } = this.snapshot;
    return repeat(
      choices,
      (choice) => choice.value,
      (choice) =>
        html`<button
          ${this.hints.button({
            id: `choice:${encodeURIComponent(choice.value)}`,
            label: message(copy.choiceAction, {
              verb: actionVerb,
              choice: choice.label,
            }),
            when: choice.value !== selected,
          })}
          type="button"
          data-segmented-value=${choice.value}
          aria-label=${choice.label}
          aria-describedby=${`mark-${encodeURIComponent(choice.value)}`}
          aria-pressed=${choice.value === selected ? "true" : "false"}
          title=${choice.title || choice.label}
          @click=${() => this.choose(choice.value)}
        ><span><span class="segmented-choice-icon" aria-hidden="true">${inlineIcon(
          choice.icon,
          "",
          "segmented-choice-svg",
        )}</span><span class="segmented-choice-label">${choice.label}</span><span
          id=${`mark-${encodeURIComponent(choice.value)}`}
          class="segmented-choice-mark"
        ><slot name=${choice.value}></slot></span></span></button>`,
    );
  }

  override updated() {
    this.setAttribute("role", "group");
    this.setAttribute("aria-label", this.snapshot.label);
    this.toggleAttribute("data-empty", this.snapshot.choices.length === 0);
  }

  setSnapshot(
    snapshot: {
      label?: string;
      selected?: string;
      choices?: Array<Partial<SegmentedChoice> | null | undefined>;
      actionVerb?: string;
    } = {},
  ) {
    const seen = new Set<string>();
    const choices = Array.isArray(snapshot.choices)
      ? snapshot.choices
          .map((choice) => ({
            value: `${choice?.value ?? ""}`,
            label: `${choice?.label ?? ""}`,
            icon: `${choice?.icon ?? ""}`,
            title: `${choice?.title ?? ""}`,
          }))
          .filter((choice) => {
            if (
              !choice.value ||
              !choice.label ||
              !choice.icon ||
              seen.has(choice.value)
            ) {
              return false;
            }
            seen.add(choice.value);
            return true;
          })
      : [];

    this.snapshot = {
      label: `${snapshot.label ?? message(copy.options)}`,
      selected: `${snapshot.selected ?? ""}`,
      choices,
      actionVerb: `${snapshot.actionVerb ?? message(copy.select)}`,
    };
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  async focusChoice(value: string) {
    await this.updateComplete;
    this.renderRoot
      .querySelector<HTMLButtonElement>(
        `button[data-segmented-value="${CSS.escape(value)}"]`,
      )
      ?.focus();
  }

  private choose(value: string) {
    this.dispatchEvent(
      new CustomEvent<SegmentedControlIntentDetail>(
        "caffold:segmented-control-intent",
        {
          bubbles: true,
          composed: true,
          detail: { value },
        },
      ),
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-segmented-control": CaffoldSegmentedControl;
  }

  interface HTMLElementEventMap {
    "caffold:segmented-control-intent": CustomEvent<SegmentedControlIntentDetail>;
  }
}
