import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import type { ActiveBot, Workspace } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { message } from "#app/localization.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import { type BotChoice, toggled } from "../bot-choice.js";
import { copy } from "./bot-filter.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./bot-filter.css.js";

/**
 * Which Bots the shared calendar shows, out of those with any schedule. It
 * stays open for several choices.
 */
@customElement("caffold-bot-filter")
export class CaffoldBotFilter extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".trigger"),
    scopedStyle(actionIcon, ".icon"),
    styles,
  ];

  @property({ attribute: false }) accessor groups: Workspace[] = [];
  // Nothing can be chosen until these are known.
  @property({ attribute: false })
  accessor scheduled: ReadonlySet<string> | null = null;
  @property({ attribute: false }) accessor choice: BotChoice = null;

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly panel = new DrawnRef<HTMLElement>(this);
  private readonly options = new DrawnRef<HTMLElement>(this);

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
      scroll: (pull) => this.surfaces.scope(pull),
    });
  }

  override render() {
    const label = message(copy.label);
    const chosen = this.chosen;

    return html`
      <button
        ${this.hints.button({
          id: "bot-filter",
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        })}
        type="button"
        class="trigger"
        popovertarget="bots"
        aria-label=${`${label} · ${chosen}`}
        ?disabled=${!(this.scheduled && this.bots.length)}
      >${chosen}${inlineIcon("ChevronDown", "", "icon")}</button>
      <div
        ${drawn(this.panel)}
        ${this.keyboard.popover({ id: "bot-filter", label, sessionBound: true })}
        class="panel"
        id="bots"
        popover="auto"
        role="group"
        aria-label=${label}
        @beforetoggle=${returnPopoverFocus}
        @caffold:keyboard-session-dismiss=${this.close}
      >
        <div class="all">
          ${this.bulk("select-all", "ListChecks", message(copy.selectAll), null, this.choice === null)}
          ${this.bulk("clear-all", "ListX", message(copy.clearAll), new Set(), this.count === 0)}
        </div>
        <div
          class="options"
          ${drawn(this.options)}
          ${this.surfaces.surface({
            id: "bots",
            label: () => label,
            clipRoots: () => [this.options.value],
          })}
        >
          ${repeat(
            this.offered,
            ({ workspaceId }) => workspaceId,
            ({ workspaceId, name, bots }) => html`
              <section aria-labelledby=${workspaceId}>
                <h3 id=${workspaceId}><bdi>${name}</bdi></h3>
                ${repeat(
                  bots,
                  ({ botId }) => botId,
                  (bot) => this.option(bot),
                )}
              </section>
            `,
          )}
        </div>
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </div>
    `;
  }

  private bulk(
    id: string,
    icon: string,
    label: string,
    choice: BotChoice,
    current: boolean,
  ) {
    return html`<button
      ${this.hints.button({
        id,
        label,
        action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
      })}
      type="button"
      ?disabled=${current}
      @click=${() => this.choose(choice)}
    >${inlineIcon(icon, "", "icon")}${label}</button>`;
  }

  private option({ botId, title }: ActiveBot) {
    const name = title || message(copy.newBot);
    const shown = this.choice?.has(botId) ?? true;

    return html`<button
      ${this.hints.button({
        id: `bot:${botId}`,
        label: name,
        action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        clipRoots: () => [this.options.value],
        badgeAt: "center-end",
      })}
      type="button"
      class="option"
      aria-pressed=${String(shown)}
      @click=${() => this.choose(toggled(this.choice, botId, this.bots))}
    >
      <span class="mark">${shown ? inlineIcon("Check", "", "icon") : nothing}</span>
      <bdi>${name}</bdi>
    </button>`;
  }

  private get offered() {
    return this.groups
      .map((group) => ({
        ...group,
        bots: group.bots.filter(
          ({ botId }) => this.scheduled?.has(botId) ?? true,
        ),
      }))
      .filter(({ bots }) => bots.length);
  }

  private get bots() {
    return this.offered.flatMap(({ bots }) => bots.map(({ botId }) => botId));
  }

  // A Bot that is gone leaves the count, though the choice still names it.
  private get count() {
    return this.bots.filter((id) => this.choice?.has(id) ?? true).length;
  }

  private get chosen() {
    if (this.choice === null) return message(copy.allBots);
    if (!this.count) return message(copy.none);
    return message(copy.some, { count: this.count });
  }

  private choose(choice: BotChoice) {
    this.dispatchEvent(
      new CustomEvent<BotChoice>("caffold:bot-choice", { detail: choice }),
    );
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:bot-choice": CustomEvent<BotChoice>;
  }

  interface HTMLElementTagNameMap {
    "caffold-bot-filter": CaffoldBotFilter;
  }
}
