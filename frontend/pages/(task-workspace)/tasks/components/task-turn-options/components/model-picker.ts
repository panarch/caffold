import { html, nothing, type TemplateResult } from "lit";
import { customElement } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import {
  directionalValue,
  displayLocale,
  message as translate,
} from "#app/localization.js";
import { copy } from "./model-picker.locale.js";
import "#app/keyboard-navigation/components/presentation.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import {
  buttonClasses,
  constrainPickerPopover,
  hidePopover,
  LOADING_SLOT,
  optionLabel,
  pickerPopoverId,
  selectedCheck,
} from "../picker-popover.js";

import buttonStyle from "#app/component-styles/button.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import loadingRing from "../component-styles/loading-ring.css.js";
import optionCheck from "../component-styles/option-check.css.js";
import pickerButton from "../component-styles/picker-button.css.js";
import pickerOption from "../component-styles/picker-option.css.js";
import pickerPopover from "../component-styles/picker-popover.css.js";
import styles from "./model-picker.css.js";

// The speed a turn runs at when nothing faster was chosen. Every other speed
// is the agent's own name, offered by the model it belongs to.
export const NORMAL_SPEED = "default";

interface SpeedOption {
  id: string;
  name: string;
}

export interface ModelPickerOption {
  provider: string;
  model: string;
  displayName: string;
  supportedReasoningEfforts: string[];
  // Beyond NORMAL_SPEED, in the order the agent gave them.
  speeds: SpeedOption[];
}

// An agent the menu lists, and whether its models are still on their way,
// answered, or could not be read and why.
export interface ModelPickerAgent {
  provider: string;
  state: "pending" | "answered" | "failed";
  reason: string;
}

export interface ModelPickerSnapshot {
  offered: ModelPickerOption[];
  agents: ModelPickerAgent[];
  // Every agent the menu could list answered that it is not installed.
  noAgentInstalled: boolean;
  // The agent the menu opens on.
  browse: string;
  selected: ModelPickerOption | null;
  effort: string;
  speed: string;
  provider: string;
  showLoading: boolean;
  unavailableReason: string;
  locked: boolean;
  lockedReason: string;
  placement: "above" | "below";
}

export type ModelPickerIntent =
  | { type: "open" }
  | { type: "model"; model: string; provider: string }
  | { type: "effort"; effort: string }
  | { type: "speed"; speed: string }
  | { type: "handoff"; provider: string; opener: HTMLButtonElement | null }
  | { type: "settings"; provider: string };

/** The model menu browses agents locally. A selection or handoff goes to the turn options. */
@customElement("caffold-task-model-picker")
export class CaffoldTaskModelPicker extends CaffoldElement {
  static override styles = [
    scopedStyle(pickerButton, ".task-model-button"),
    scopedStyle(pickerPopover, ".task-model-popover"),
    scopedStyle(pickerOption, ".task-model-option"),
    scopedStyle(optionCheck, ".task-option-check"),
    scopedStyle(loadingRing, ".task-picker-spinner"),
    scopedStyle(busySpin, ".task-picker-spinner"),
    scopedStyle(buttonStyle, ".task-model-action-button"),
    styles,
  ];

  private state!: ModelPickerSnapshot;
  private readonly popoverId = pickerPopoverId("model");
  private readonly button = new DrawnRef<HTMLButtonElement>(this);
  private readonly menu = new DrawnRef<HTMLElement>(this);
  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly modelList = new DrawnRef<HTMLElement>(this);
  private browsedProvider = "";

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.closeMenu();
  }

  closeMenu() {
    hidePopover(this.menu.value);
  }

  actionHintScope(pull: ActionHintPull) {
    return this.hints.scope(pull);
  }

  keyboardNavigationContexts(scopeId: string) {
    const blocked = this.state.locked;
    return this.keyboard.contexts({
      scopeId,
      actionHints: (pull) => ({ ...this.hints.scope(pull), blocked }),
      scroll: (pull) => ({ ...this.surfaces.scope(pull), blocked }),
    });
  }

  setSnapshot(state: ModelPickerSnapshot) {
    if (state.provider !== this.state?.provider) {
      this.browsedProvider = "";
    }
    this.state = state;
    this.requestUpdate();
    this.performUpdate();
  }

  override render() {
    if (!this.state) return nothing;
    const { offered, selected } = this.state;
    const model = this.control();
    let content: TemplateResult;
    if (this.state.agents.length) {
      content = this.modelBrowser(offered, selected);
    } else if (this.state.noAgentInstalled) {
      content = unavailableModels(
        this.state.unavailableReason,
        "",
        translate(copy.openSettings),
        this.hints,
      );
    } else {
      content = html`<section>
        <p>${translate(copy.model)}</p>
        ${modelFallback(this.state.unavailableReason)}
      </section>`;
    }
    return html`
      <button
        ${drawn(this.button)}
        ${this.hints.button({
          id: "model",
          label: model.label,
          action: ACTION_HINT_ACTION.MODEL_CHOOSE,
        })}
        type="button"
        class=${buttonClasses("task-model-button", {
          "has-speed": Boolean(model.speed),
          "has-effort": Boolean(model.effort),
          "is-unavailable": model.unavailable,
          "is-deferred": model.deferred,
        })}
        style=${`anchor-name: --${this.popoverId}`}
        popovertarget=${this.popoverId}
        popovertargetaction="toggle"
        aria-label=${model.label}
        title=${model.title}
        aria-busy=${model.busy ? "true" : nothing}
        ?disabled=${model.disabled}
      >${model.pending ? LOADING_SLOT : modelSummary(model)}</button>
      <div
        ${drawn(this.menu)}
        ${this.keyboard.popover({
          id: "model-options",
          label: translate(copy.modelOptions),
          sessionBound: true,
        })}
        style=${`--task-menu-anchor: --${this.popoverId}`}
        id=${this.popoverId}
        data-placement=${this.state.placement}
        class="task-model-popover"
        popover="auto"
        role="menu"
        aria-label=${model.popoverLabel}
        @beforetoggle=${this.handleBeforeToggle}
        @caffold:keyboard-session-dismiss=${this.closeMenu}
        @click=${this.handleClick}
      >
        <div class="task-model-popover-content">${content}</div>
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </div>
    `;
  }

  private control() {
    const { selected: model, effort, locked, unavailableReason } = this.state;
    const speed =
      model?.speeds.find((option) => option.id === this.state.speed) ?? null;
    const modelPending = !model && !unavailableReason;
    const modelUnavailable = !model && Boolean(unavailableReason);
    const modelName = model?.displayName ?? translate(copy.model);
    // Not every model works at more than one depth. One that does not has
    // nothing to choose, and a placeholder in the summary would read as a
    // depth it was set to.
    const efforts = model?.supportedReasoningEfforts ?? [];
    const effortValue = efforts.length
      ? effort || translate(copy.reasoning)
      : "";
    const chosen = listPhrase(
      [
        "model",
        efforts.length ? "reasoning" : "",
        model?.speeds.length ? "speed" : "",
      ].filter(Boolean),
    );
    const summary = [modelName, effortValue, speed?.name ?? ""]
      .filter(Boolean)
      .join(" · ");

    return {
      disabled: locked,
      busy: modelPending,
      pending: modelPending,
      deferred: modelPending && !this.state.showLoading,
      label: translate(copy.chooseChosen, { chosen }),
      popoverLabel: translate(copy.initialRestOptions, {
        initial: chosen.charAt(0).toUpperCase(),
        rest: chosen.slice(1),
      }),
      title: locked
        ? this.state.lockedReason ||
          translate(copy.modelReasoningAndSpeedCanBeChangedAfterActive)
        : modelPending
          ? translate(copy.loadingModels)
          : modelUnavailable
            ? translate(copy.modelsCouldNotBeLoadedUnavailableReason, {
                unavailableReason: this.state.unavailableReason,
              })
            : summary,
      unavailable: modelUnavailable,
      name: compactModelLabel(modelName),
      effort: effortValue,
      speed,
    };
  }

  private modelBrowser(
    offered: ModelPickerOption[],
    model: ModelPickerOption | null,
  ) {
    const { agents } = this.state;
    const browsed =
      agents.find((agent) => agent.provider === this.browsedProvider) ??
      agents.find((agent) => agent.provider === this.state.browse) ??
      agents[0];
    const provider = browsed?.provider ?? "";
    const label = PROVIDER_LABELS[provider] ?? provider;
    // An agent whose models could not be read says why in their place, with
    // the way to its Settings; one whose models are still on their way says
    // so; another agent of an existing Task offers the handoff; otherwise the
    // agent's models and the chosen one's settings.
    let content: TemplateResult;
    if (browsed?.state === "failed") {
      content = unavailableModels(
        translate(copy.modelsCouldNotBeLoadedUnavailableReason, {
          unavailableReason: browsed.reason,
        }),
        provider,
        translate(copy.openLabelSettings, { label: directionalValue(label) }),
        this.hints,
      );
    } else if (browsed?.state !== "answered") {
      content = html`<section>
        <p>${translate(copy.model)}</p>
        ${modelFallback("")}
      </section>`;
    } else if (this.state.provider && provider !== this.state.provider) {
      content = html`<section class="task-model-handoff" aria-label=${translate(copy.continueWithLabel, { label })}>
        <h3>${translate(copy.continueWithLabel, { label })}</h3>
        <p>${translate(copy.startNewTaskInSameDirectoryLabelReadsConversation, { label })}</p>
        <button
          ${this.hints.button({ id: `handoff:${provider}`, label: translate(copy.continueWithLabel, { label }), action: ACTION_HINT_ACTION.BUTTON_ACTIVATE, badgeAt: "top-end" })}
          type="button" class="task-model-action-button"
          data-turn-options-action="handoff" data-provider=${provider}
        >${inlineIcon("ArrowRight", "", "task-model-action-icon")}<span>${translate(copy.continueWithLabel, { label })}</span></button>
      </section>`;
    } else {
      content = html`<section class="task-models" aria-label=${translate(copy.models)}>
        <p>${translate(copy.model)}</p>
        <div
          ${drawn(this.modelList)}
          ${this.surfaces.surface({
            id: "models",
            label: () => translate(copy.models),
            axes: ["vertical"],
          })}
          class="task-model-list"
        >${repeat(
          offered.filter((option) => option.provider === provider),
          (option) => `${option.provider}:${option.model}`,
          (option) =>
            modelOption(option, model, this.hints, () => [
              this.modelList.value,
            ]),
        )}</div>
      </section>
      <div class="task-model-settings">${
        model?.provider === provider
          ? modelSettings(
              model,
              this.state.effort,
              this.state.speed,
              this.hints,
            )
          : nothing
      }</div>`;
    }
    return html`
      <div class="task-model-browser">
        <section class="task-provider-options" aria-label=${translate(copy.providers)}>
          <p>${translate(copy.provider)}</p>
          <div class="task-provider-list">${repeat(
            agents,
            (agent) => agent.provider,
            (agent) => providerOption(agent, provider, this.hints),
          )}</div>
        </section>
        <div class="task-provider-models">${content}</div>
      </div>
    `;
  }

  private handleBeforeToggle(event: ToggleEvent) {
    const popover = this.menu.value;
    if (event.target !== popover || !popover) return;
    if (event.newState === "open") {
      if (this.state.locked) {
        event.preventDefault();
        return;
      }
      this.browsedProvider = this.state.browse;
      this.requestUpdate();
      this.performUpdate();
      this.emitIntent({ type: "open" });
      constrainPickerPopover(popover, this.button.value, this.state.placement);
    }
    returnPopoverFocus(event);
  }

  private handleClick(event: Event) {
    const action =
      event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>("[data-turn-options-action]")
        : null;
    if (!action || !this.renderRoot.contains(action) || this.state.locked) {
      return;
    }
    const { dataset } = action;
    const type = dataset.turnOptionsAction;
    if (type === "browse-provider") {
      this.browseProvider(dataset.provider ?? "");
    } else if (type === "handoff") {
      this.emitIntent({
        type: "handoff",
        provider: dataset.provider ?? "",
        opener: this.button.value ?? null,
      });
    } else if (type === "settings") {
      this.emitIntent({ type: "settings", provider: dataset.provider ?? "" });
    } else if (type === "select-model") {
      this.emitIntent({
        type: "model",
        model: dataset.model ?? "",
        provider: dataset.provider ?? "",
      });
    } else if (type === "select-effort") {
      this.closeMenu();
      this.emitIntent({ type: "effort", effort: dataset.effort ?? "" });
    } else if (type === "select-speed") {
      this.closeMenu();
      this.emitIntent({ type: "speed", speed: dataset.speed ?? NORMAL_SPEED });
    }
  }

  private browseProvider(provider: string) {
    if (!this.state.agents.some((agent) => agent.provider === provider)) {
      return;
    }
    this.browsedProvider = provider;
    this.requestUpdate();
    this.performUpdate();
  }

  private emitIntent(detail: ModelPickerIntent) {
    this.dispatchEvent(
      new CustomEvent<ModelPickerIntent>("caffold:task-model-picker-intent", {
        detail,
      }),
    );
  }
}

function compactModelLabel(label: string) {
  return label
    .trim()
    .replace(/^GPT(?:-|\s)+/i, "")
    .replaceAll("-", " ");
}

// "model", "model and reasoning", "model, reasoning, and speed".
function listPhrase(parts: string[]) {
  return new Intl.ListFormat(displayLocale(), { type: "conjunction" }).format(
    parts,
  );
}

function modelSummary(model: {
  unavailable: boolean;
  name: string;
  effort: string;
  speed: SpeedOption | null;
}) {
  if (model.unavailable) {
    return html`<span class="task-model-name">${translate(copy.unavailable)}</span>`;
  }
  return html`<span class="task-model-name">${model.name}</span>${
    model.effort
      ? html`<span class="task-model-effort"> · ${model.effort}</span>`
      : nothing
  }${
    model.speed
      ? html`<span class="task-model-speed" title=${model.speed.name}>${inlineIcon(
          speedIcon(model.speed.id),
          model.speed.name,
          "task-model-speed-icon",
        )}</span>`
      : nothing
  }`;
}

// Codex names its fastest tier `ultrafast`; every other faster speed is drawn
// as fast.
function speedIcon(speed: string) {
  return speed === "ultrafast" ? "Rocket" : "Zap";
}

// An agent whose models could not be read keeps its place in red, with the
// reason in its tooltip as well as beside the list once it is browsed.
function providerOption(
  agent: ModelPickerAgent,
  browsedProvider: string,
  hints: ActionHints,
) {
  const { provider } = agent;
  const label = PROVIDER_LABELS[provider] ?? provider;
  const failed = agent.state === "failed";
  return html`<button
    ${hints.button({
      id: `provider:${encodeURIComponent(provider)}`,
      label,
      action: ACTION_HINT_ACTION.MODEL_PROVIDER_BROWSE,
      badgeAt: "center-end",
    })}
    type="button"
    class=${buttonClasses("task-model-option task-provider-option", {
      "is-unavailable": failed,
    })}
    title=${
      failed
        ? translate(copy.modelsCouldNotBeLoadedUnavailableReason, {
            unavailableReason: agent.reason,
          })
        : nothing
    }
    data-turn-options-action="browse-provider"
    data-provider=${provider}
    aria-pressed=${provider === browsedProvider ? "true" : "false"}
  ><span><strong>${label}</strong></span></button>`;
}

function modelOption(
  option: ModelPickerOption,
  selectedModel: ModelPickerOption | null,
  hints: ActionHints,
  clipRoots: () => Array<Element | undefined>,
) {
  const selected =
    option.model === selectedModel?.model &&
    option.provider === selectedModel?.provider;
  const id = `${encodeURIComponent(option.provider)}:${encodeURIComponent(
    option.model,
  )}`;
  return html`<button
    ${hints.button({
      id: `model:${id}`,
      label: optionLabel(option.displayName, selected),
      action: ACTION_HINT_ACTION.MODEL_SELECT,
      badgeAt: "center-start",
      clipRoots,
    })}
    type="button"
    class="task-model-option has-leading-check"
    data-turn-options-action="select-model"
    data-provider=${option.provider}
    data-model=${option.model}
    aria-pressed=${selected ? "true" : "false"}
    ?autofocus=${selected}
  >
    <span><strong>${option.displayName}</strong></span>
    ${selected ? selectedCheck() : nothing}
  </button>`;
}

function modelSettings(
  model: ModelPickerOption,
  effort: string,
  speed: string,
  hints: ActionHints,
) {
  const efforts = model.supportedReasoningEfforts;
  if (!efforts.length && !model.speeds.length) {
    return nothing;
  }
  return html`<hr>
    ${
      efforts.length
        ? html`<section aria-label=${translate(copy.reasoningLevel)}>
            <p>${translate(copy.reasoningLevel)}</p>
            <div class="task-model-setting-options">${repeat(
              efforts,
              (value) => value,
              (value) => reasoningOption(value, effort, hints),
            )}</div>
          </section>`
        : nothing
    }
    ${
      model.speeds.length
        ? html`<section aria-label=${translate(copy.speed)}>
            <p>${translate(copy.speed)}</p>
            <div class="task-model-setting-options">
              ${speedOption(NORMAL_SPEED, translate(copy.normal), speed, hints)}
              ${repeat(
                model.speeds,
                (option) => option.id,
                (option) => speedOption(option.id, option.name, speed, hints),
              )}
            </div>
          </section>`
        : nothing
    }`;
}

function reasoningOption(
  value: string,
  selectedEffort: string,
  hints: ActionHints,
) {
  const selected = value === selectedEffort;
  return html`<button
    ${hints.button({
      id: `reasoning:${encodeURIComponent(value)}`,
      label: optionLabel(value, selected),
      action: ACTION_HINT_ACTION.REASONING_SELECT,
      badgeAt: "center-start",
    })}
    type="button"
    class="task-model-option has-leading-check"
    data-turn-options-action="select-effort"
    data-effort=${value}
    aria-pressed=${selected ? "true" : "false"}
  >
    <span><strong>${value}</strong></span>
    ${selected ? selectedCheck() : nothing}
  </button>`;
}

function speedOption(
  speed: string,
  name: string,
  selectedSpeed: string,
  hints: ActionHints,
) {
  const selected = speed === selectedSpeed;
  return html`<button
    ${hints.button({
      id: `speed:${encodeURIComponent(speed)}`,
      label: optionLabel(name, selected),
      action: ACTION_HINT_ACTION.SPEED_SELECT,
      badgeAt: "center-start",
    })}
    type="button"
    class="task-model-option has-leading-check"
    data-turn-options-action="select-speed"
    data-speed=${speed}
    aria-pressed=${selected ? "true" : "false"}
  >
    <span><strong>${name}</strong></span>
    ${selected ? selectedCheck() : nothing}
  </button>`;
}

// Why models cannot be offered here, and the way to the Settings page where
// that is fixed: an agent's own page, or the first page for `provider` "".
function unavailableModels(
  note: string,
  provider: string,
  action: string,
  hints: ActionHints,
) {
  return html`<section class="task-model-unavailable">
    <p>${translate(copy.model)}</p>
    <p class="task-model-note">${note}</p>
    <button
      ${hints.button({
        id: `settings:${encodeURIComponent(provider)}`,
        label: action,
        action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        badgeAt: "top-end",
      })}
      type="button"
      class="task-model-action-button"
      data-turn-options-action="settings"
      data-provider=${provider}
    >${inlineIcon("Settings", "", "task-model-action-icon")}<span>${action}</span></button>
  </section>`;
}

// A list that cannot be read is a failure to report, not a gap to fill; a
// reload asks again.
function modelFallback(reason: string) {
  if (!reason) {
    return html`<p class="task-model-note"><caffold-loading-text
        >${translate(copy.loadingModels2)}</caffold-loading-text
      ></p>`;
  }
  const message = translate(copy.modelsCouldNotBeLoadedReasonReloadPageTry, {
    reason,
  });
  return html`<p class="task-model-note">${message}</p>`;
}

const PROVIDER_LABELS: Record<string, string> = {
  codex: "Codex",
  claude: "Claude",
  grok: "Grok",
  antigravity: "Antigravity",
  copilot: "GitHub Copilot",
};

declare global {
  interface HTMLElementEventMap {
    "caffold:task-model-picker-intent": CustomEvent<ModelPickerIntent>;
  }

  interface HTMLElementTagNameMap {
    "caffold-task-model-picker": CaffoldTaskModelPicker;
  }
}
