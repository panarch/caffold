import { html } from "lit";
import { customElement } from "lit/decorators.js";
import {
  type ActionHintPull,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type AgentModels,
  type AgentPermissionModes,
  getAgentModels,
  getAgentPermissions,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message as translate } from "#app/localization.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { cleanLogicalPath } from "../task-format.js";
import {
  type CaffoldTaskModelPicker,
  type ModelPickerOption,
  NORMAL_SPEED,
} from "./task-turn-options/components/model-picker.js";
import { copy } from "./task-turn-options.locale.js";
import "./task-turn-options/components/permission-picker.js";
import type {
  CaffoldTaskPermissionPicker,
  PermissionOption,
} from "./task-turn-options/components/permission-picker.js";

import styles from "./task-turn-options.css.js";

export { NORMAL_SPEED };

// The owner's initial choices. A new Task may prefer an agent without binding
// its conversation; an existing Task or Section supplies its last settings.
export interface TurnOptionsSelection {
  provider?: string;
  // The agent `model` belongs to, which a Section remembers with it. Only that
  // agent's list is searched for the model; it binds nothing.
  modelProvider?: string;
  model?: string;
  effort?: string;
  speed?: string;
  permissionMode?: string;
}

// What an owner hands the turn options. `provider` names the agent a Task
// already belongs to; empty means a Task that does not exist yet, where every
// agent's models are on offer. Handoff lets an existing Task browse other
// agents without making their models eligible for its next turn.
export interface TurnOptionsContext {
  cwd?: string;
  initialSelection?: TurnOptionsSelection;
  locked?: boolean;
  // Why the owner locks the choices, when it says.
  lockedReason?: string;
  placement?: "above" | "below";
  provider?: string;
  allowHandoff?: boolean;
  // The owner is taking voice input; a phone in portrait leaves the row to it.
  voiceInput?: boolean;
}

// What a turn started now would run under.
export interface TurnSubmissionOptions {
  model?: string;
  provider?: string;
  effort?: string;
  speed: string;
  permissionMode?: string;
}

// What the control shows, and which of it a person picked. Every change is
// announced with it.
export interface TurnOptionsSnapshot {
  model: string;
  effort: string;
  speed: string;
  permissionMode: string;
  modelExplicit: boolean;
  speedExplicit: boolean;
  permissionExplicit: boolean;
}

export interface TurnOptionsHandoffIntent {
  provider: string;
  opener: HTMLElement | null;
}

// A list that arrives quickly is never seen loading; only one still pending
// after this long earns a spinner in the closed control.
const LOADING_DELAY_MS = 180;

interface ResolvedContext {
  cwd: string;
  initialSelection: TurnOptionsSelection;
  locked: boolean;
  lockedReason: string;
  placement: "above" | "below";
  provider: string;
  allowHandoff: boolean;
  voiceInput: boolean;
}

type ModelIdentity = Pick<ModelPickerOption, "provider" | "model">;

interface ModelOption extends ModelPickerOption {
  isDefault: boolean;
  defaultReasoningEffort: string;
}

// What a person picked during this editing lifetime, and null where they
// picked nothing. Everything the control shows is worked out again from this,
// what the Task or Section last ran under, and the lists the agents answered.
interface Choice {
  model: ModelIdentity | null;
  effort: string | null;
  speed: string | null;
  permissionMode: string | null;
}

interface UnavailableAgent {
  provider: string;
  message: string;
}

// The directory, agent, and model a permission list is asked for.
interface PermissionTarget extends ModelIdentity {
  cwd: string;
  key: string;
}

// A permission list answered or refused for its target.
interface PermissionList {
  target: PermissionTarget;
  options: PermissionOption[];
  defaultMode: string;
  fixedWhenConversationStarts: boolean;
  error: unknown;
}

interface LoadingFeedback {
  timer: number | null;
  visible: boolean;
}

/**
 * The model, reasoning, speed, and approval mode a turn runs under, as two
 * compact controls that each open a menu.
 *
 * The agents answer which models they offer and which modes a model allows;
 * the control shows what a turn started now would run under and announces
 * every change of it, so an owner sends only once the mode is known.
 */
@customElement("caffold-task-turn-options")
export class CaffoldTaskTurnOptions extends CaffoldElement {
  static override styles = styles;

  private context: ResolvedContext = {
    cwd: ".",
    initialSelection: {},
    locked: false,
    lockedReason: "",
    placement: "below",
    provider: "",
    allowHandoff: false,
    voiceInput: false,
  };
  private choice = createChoice();
  private modelOptions: ModelOption[] = [];
  private unavailableAgents: UnavailableAgent[] = [];
  private modelLoading = false;
  private modelLoaded = false;
  private modelError: unknown = null;
  private modelRequestId = 0;
  private modelLoadingFeedback = createLoadingFeedback();
  // The last permission list answered or refused, kept with the directory,
  // agent, and model it was asked for; and the one on its way.
  private permissionList: PermissionList | null = null;
  private permissionRequest: PermissionTarget | null = null;
  private permissionRequestId = 0;
  private permissionLoadingFeedback = createLoadingFeedback();
  private choiceVersion = 0;
  private readonly modelPicker = new DrawnRef<CaffoldTaskModelPicker>(this);
  private readonly permissionPicker = new DrawnRef<CaffoldTaskPermissionPicker>(
    this,
  );
  private readonly reviewerChanged = () => this.forgetPermissionList();

  // An owner shows the control as it is mounted, and a dialog that opens at
  // once moves focus into it.
  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener(
      "caffold:decision-model-settings-changed",
      this.reviewerChanged,
    );
    void this.loadModels();
    this.requestPermissionList();
    this.draw();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener(
      "caffold:decision-model-settings-changed",
      this.reviewerChanged,
    );
    // A list still on its way is asked for again when the control returns.
    this.modelRequestId += 1;
    this.permissionRequestId += 1;
    this.modelLoading = false;
    this.permissionRequest = null;
    this.endLoadingFeedback(this.modelLoadingFeedback);
    this.endLoadingFeedback(this.permissionLoadingFeedback);
  }

  setContext(context: TurnOptionsContext = {}) {
    const next: ResolvedContext = {
      ...this.context,
      ...context,
      cwd: cleanLogicalPath(context.cwd ?? this.context.cwd),
      initialSelection: {
        ...this.context.initialSelection,
        ...context.initialSelection,
      },
      locked: Boolean(context.locked),
      lockedReason: `${context.lockedReason ?? ""}`,
      placement: context.placement === "above" ? "above" : "below",
      provider: (context.provider ?? this.context.provider).trim(),
      allowHandoff: Boolean(context.allowHandoff ?? this.context.allowHandoff),
      voiceInput: Boolean(context.voiceInput),
    };
    const changed =
      next.cwd !== this.context.cwd ||
      next.locked !== this.context.locked ||
      next.lockedReason !== this.context.lockedReason ||
      next.placement !== this.context.placement ||
      next.voiceInput !== this.context.voiceInput ||
      next.provider !== this.context.provider ||
      next.allowHandoff !== this.context.allowHandoff ||
      !sameSelection(next.initialSelection, this.context.initialSelection);
    this.context = next;
    if (next.locked) {
      this.hidePopovers();
    }
    if (changed) {
      this.reconcile();
    }
    return changed;
  }

  reset(context: TurnOptionsContext = {}) {
    this.choiceVersion += 1;
    this.choice = createChoice();
    this.context = {
      ...this.context,
      cwd: cleanLogicalPath(context.cwd ?? this.context.cwd),
      initialSelection: { ...context.initialSelection },
      locked: Boolean(context.locked),
      lockedReason: `${context.lockedReason ?? ""}`,
      placement: context.placement === "above" ? "above" : "below",
      provider: (context.provider ?? "").trim(),
      allowHandoff: Boolean(context.allowHandoff),
      voiceInput: Boolean(context.voiceInput),
    };
    this.hidePopovers();
    this.reconcile();
  }

  // What a turn started now would run under, which is what the control shows.
  // Owners send it only once readyForSubmission() allows it.
  submissionOptions(): TurnSubmissionOptions {
    const model = this.selectedModel();
    const effort = this.selectedEffort();
    const permission = this.selectedPermission();
    return {
      // Which agent runs the Task comes from the model that was chosen. The
      // list said which agent offers each one, so nothing has to be inferred
      // from the name.
      ...(model ? { model: model.model, provider: model.provider } : {}),
      ...(effort ? { effort } : {}),
      speed: this.selectedSpeed(),
      ...(permission ? { permissionMode: permission.mode } : {}),
    };
  }

  // A turn carries a mode from the list answered for the chosen model, so it
  // waits for that list. A list that could not be read, or that allows no
  // mode, holds it as well: nothing is sent under a mode nobody was shown.
  readyForSubmission() {
    return Boolean(this.selectedPermission());
  }

  choiceRevision() {
    return this.choiceVersion;
  }

  resetOverrides(expectedRevision?: number) {
    if (
      expectedRevision !== undefined &&
      expectedRevision !== this.choiceVersion
    ) {
      return false;
    }
    this.choiceVersion += 1;
    this.choice = createChoice();
    this.reconcile();
    return true;
  }

  holdSubmissionOptions(options: Partial<TurnSubmissionOptions> = {}) {
    this.choiceVersion += 1;
    if (options.model) {
      this.choice.model = {
        provider: options.provider ?? "",
        model: options.model,
      };
      this.choice.effort = options.effort || null;
      this.choice.speed = options.speed ?? null;
    }
    if (options.permissionMode) {
      this.choice.permissionMode = options.permissionMode;
    }
    this.reconcile();
  }

  resetSpeed() {
    this.choiceVersion += 1;
    this.choice.speed = null;
    this.reconcile();
  }

  snapshot(): TurnOptionsSnapshot {
    return {
      model: this.selectedModel()?.model ?? "",
      effort: this.selectedEffort(),
      speed: this.selectedSpeed(),
      permissionMode: this.selectedPermission()?.mode ?? "",
      modelExplicit: this.choice.model !== null,
      speedExplicit: this.choice.speed !== null,
      permissionExplicit: this.choice.permissionMode !== null,
    };
  }

  hidePopovers() {
    this.modelPicker.value?.closeMenu();
    this.permissionPicker.value?.closeMenu();
  }

  // A mode can stop being withheld without the choice changing, because what
  // Caffold's own reviewer needs is configured elsewhere. Forgetting the
  // answered list is what asks again; keeping it would go on passing over a
  // mode that is now offered, and drop a person's pick for it.
  forgetPermissionList() {
    if (!this.permissionList) {
      return;
    }
    this.permissionList = null;
    this.requestPermissionList();
  }

  // At most one permission list is on its way, and it is the one the current
  // choice needs. A list already answered or refused for that choice is not
  // asked for again; another model, a reload, or a reviewer that became
  // available asks again.
  requestPermissionList() {
    const target = this.isConnected ? this.permissionTarget() : null;
    const needed =
      target && this.permissionList?.target.key !== target.key ? target : null;
    if (this.permissionRequest && this.permissionRequest.key === needed?.key) {
      return;
    }
    if (this.permissionRequest) {
      this.permissionRequestId += 1;
      this.permissionRequest = null;
    }
    if (needed) {
      void this.loadPermissions(needed);
    } else {
      this.endLoadingFeedback(this.permissionLoadingFeedback);
    }
  }

  override render() {
    return html`
      <div class="task-turn-options-room">
        <div class="task-turn-options">
          <caffold-task-model-picker
            ${drawn(this.modelPicker)}
            class="task-model-picker"
            @caffold:task-model-picker-intent=${this.handleModelIntent}
          ></caffold-task-model-picker>
          <caffold-task-permission-picker
            ${drawn(this.permissionPicker)}
            class="task-permission-picker"
            ?hidden=${!this.selectedModel()}
            @caffold:task-permission-picker-select=${this.handlePermissionSelect}
          ></caffold-task-permission-picker>
        </div>
      </div>
    `;
  }

  override updated() {
    const { provider, locked, lockedReason, placement, voiceInput } =
      this.context;
    this.toggleAttribute("data-voice-input", voiceInput);
    const selected = this.selectedModel();
    const offered = this.offeredModels();
    const browsable = this.context.allowHandoff ? this.modelOptions : offered;
    this.modelPicker.value?.setSnapshot({
      offered,
      providers: [...new Set(browsable.map((model) => model.provider))],
      selected,
      effort: this.selectedEffort(),
      speed: this.selectedSpeed(),
      provider,
      showLoading: this.modelLoadingFeedback.visible,
      unavailableReason:
        this.modelLoaded && !selected ? this.modelUnavailableReason() : "",
      locked,
      lockedReason,
      placement,
    });
    const list = this.settledPermissionList();
    this.permissionPicker.value?.setSnapshot({
      hasModel: Boolean(selected),
      list: list && {
        options: list.options,
        error: list.error ? errorMessage(list.error) : "",
      },
      selected: this.selectedPermission(),
      fixed: this.permissionFixed(),
      showLoading: this.permissionLoadingFeedback.visible,
      locked,
      lockedReason,
      placement,
    });
  }

  actionHintScope({ scopeId = "", ...pull }: ActionHintPull = {}) {
    const options = { ...pull, scopeId: `task-composer:${scopeId}` };
    return mergeActionHintScopes(
      this.modelPicker.value?.actionHintScope(options),
      this.permissionPicker.value?.actionHintScope(options),
    );
  }

  keyboardNavigationContexts({ scopeId = "" }: { scopeId?: string } = {}) {
    const id = `task-composer:${scopeId}`;
    return mergeKeyboardNavigationContexts(
      this.modelPicker.value?.keyboardNavigationContexts(id),
      this.permissionPicker.value?.keyboardNavigationContexts(id),
    );
  }

  private handleModelIntent(
    event: HTMLElementEventMap["caffold:task-model-picker-intent"],
  ) {
    if (this.context.locked) {
      return;
    }
    const intent = event.detail;
    switch (intent.type) {
      case "open":
        this.refreshModels();
        break;
      case "model":
        this.selectModel(intent.model, intent.provider);
        break;
      case "effort":
        this.selectEffort(intent.effort);
        break;
      case "speed":
        this.selectSpeed(intent.speed);
        break;
      case "handoff":
        this.requestHandoff(intent.provider, intent.opener);
        break;
    }
  }

  private handlePermissionSelect(
    event: HTMLElementEventMap["caffold:task-permission-picker-select"],
  ) {
    if (this.context.locked || this.permissionFixed()) {
      return;
    }
    const mode = event.detail;
    if (
      !this.answeredPermissionList()?.options.some(
        (option) => option.mode === mode && option.allowed,
      )
    ) {
      return;
    }
    this.choiceVersion += 1;
    this.choice.permissionMode = mode;
    this.reconcile();
  }

  private selectModel(modelValue: string, providerValue = "") {
    const model = this.offeredModels().find(
      (option) =>
        option.model === modelValue &&
        (!providerValue || option.provider === providerValue),
    );
    if (!model) {
      return;
    }
    this.chooseModel(model);
    this.reconcile();
  }

  private selectEffort(effort: string) {
    const model = this.selectedModel();
    if (!model) {
      return;
    }
    this.chooseModel(model);
    this.choiceVersion += 1;
    this.choice.effort = effort;
    this.reconcile();
  }

  private selectSpeed(speed: string) {
    const model = this.selectedModel();
    if (!model) {
      return;
    }
    this.chooseModel(model);
    this.choiceVersion += 1;
    this.choice.speed = offeredSpeed(model, speed);
    this.reconcile();
  }

  private requestHandoff(provider: string, opener: HTMLButtonElement | null) {
    if (
      !this.context.allowHandoff ||
      !this.context.provider ||
      provider === this.context.provider ||
      !this.modelOptions.some((option) => option.provider === provider)
    ) {
      return;
    }
    this.hidePopovers();
    this.dispatchEvent(
      new CustomEvent<TurnOptionsHandoffIntent>(
        "caffold:task-turn-options-handoff",
        {
          bubbles: true,
          composed: true,
          detail: { provider, opener },
        },
      ),
    );
  }

  // Picking the model on show, or one of its settings, makes the reasoning and
  // speed shown with it the person's own. Identical effort names do not
  // establish equivalent settings on another model, so another model starts
  // from its own.
  private chooseModel(model: ModelOption) {
    if (sameModel(model, this.choice.model)) {
      return;
    }
    const shown = this.selectedModel() === model;
    const effort = shown ? this.selectedEffort() : "";
    const speed = shown ? this.selectedSpeed() : null;
    this.choiceVersion += 1;
    this.choice.model = { provider: model.provider, model: model.model };
    this.choice.effort = effort || null;
    this.choice.speed = speed;
  }

  // Any input the selection is worked out from may have changed: the list the
  // selection now needs is asked for, and the control and its owner catch up.
  private reconcile() {
    if (!this.isConnected) {
      return;
    }
    this.requestPermissionList();
    this.draw();
    this.emitChange();
  }

  private draw() {
    this.requestUpdate();
    this.performUpdate();
  }

  private emitChange() {
    this.dispatchEvent(
      new CustomEvent<TurnOptionsSnapshot>("caffold:task-turn-options-change", {
        bubbles: true,
        composed: true,
        detail: this.snapshot(),
      }),
    );
  }

  private async loadModels() {
    if (this.modelLoaded || this.modelLoading) {
      return;
    }
    this.startLoadingFeedback(this.modelLoadingFeedback);
    this.draw();
    await this.askForModels();
  }

  // An account switch or an agent update changes what the agents offer, so
  // opening the menu asks them again. The list on show stays until the answer
  // takes its place.
  private refreshModels() {
    if (this.modelLoaded && !this.modelLoading) {
      void this.askForModels();
    }
  }

  private async askForModels() {
    const requestId = ++this.modelRequestId;
    this.modelLoading = true;
    try {
      const response = await getAgentModels();
      if (requestId !== this.modelRequestId) {
        return;
      }
      this.modelOptions = modelOptions(response);
      this.unavailableAgents = unavailableAgents(response);
      this.modelError = null;
    } catch (error) {
      if (requestId !== this.modelRequestId) {
        return;
      }
      // An unreadable answer is not stood in for by the last list.
      this.modelOptions = [];
      this.unavailableAgents = [];
      this.modelError = error;
    } finally {
      if (requestId === this.modelRequestId) {
        this.modelLoading = false;
        this.modelLoaded = true;
        this.endLoadingFeedback(this.modelLoadingFeedback);
        this.reconcile();
      }
    }
  }

  private async loadPermissions(target: PermissionTarget) {
    const requestId = ++this.permissionRequestId;
    this.permissionRequest = target;
    this.startLoadingFeedback(this.permissionLoadingFeedback);
    this.draw();
    // Announced as it goes out, so an owner holding a submission for this list
    // stops before the list returns rather than after.
    this.emitChange();
    let list: PermissionList;
    try {
      const response = await getAgentPermissions(
        target.cwd,
        target.provider,
        target.model,
      );
      list = { target, ...permissionModes(response), error: null };
    } catch (error) {
      list = {
        target,
        options: [],
        defaultMode: "",
        fixedWhenConversationStarts: false,
        error,
      };
    }
    if (requestId !== this.permissionRequestId) {
      return;
    }
    this.permissionList = list;
    this.permissionRequest = null;
    this.endLoadingFeedback(this.permissionLoadingFeedback);
    this.reconcile();
  }

  // Feedback follows the list, not the request. A request superseded while
  // its list is still pending hands the count on rather than starting over;
  // only a settled list, a choice that needs none, or a disconnected control
  // ends it.
  private startLoadingFeedback(feedback: LoadingFeedback) {
    if (feedback.timer !== null || feedback.visible) {
      return;
    }
    feedback.timer = window.setTimeout(() => {
      feedback.timer = null;
      feedback.visible = true;
      this.draw();
    }, LOADING_DELAY_MS);
  }

  private endLoadingFeedback(feedback: LoadingFeedback) {
    window.clearTimeout(feedback.timer ?? undefined);
    feedback.timer = null;
    feedback.visible = false;
  }

  // The models on offer here: one agent's for an existing Task, every agent's
  // for one that does not exist yet.
  private offeredModels() {
    const provider = this.context.provider;
    if (!provider) {
      return this.modelOptions;
    }
    // An agent that could not be asked leaves its Task with no models rather
    // than with another agent's, which the conversation could not continue in.
    return this.modelOptions.filter((option) => option.provider === provider);
  }

  private initialModels() {
    const provider = this.context.initialSelection.provider;
    return this.offeredModels().filter(
      (option) => !provider || option.provider === provider,
    );
  }

  private selectedModel() {
    const offered = this.offeredModels();
    const initial = this.initialModels();
    return (
      offered.find((option) => sameModel(option, this.choice.model)) ??
      rememberedModel(initial, this.context.initialSelection) ??
      initial.find((option) => option.isDefault) ??
      initial[0] ??
      null
    );
  }

  // Reasoning and speed belong to the model they were set on: a person's to
  // the model they picked, the remembered ones to the remembered model.
  private selectedEffort() {
    const model = this.selectedModel();
    const efforts = model?.supportedReasoningEfforts ?? [];
    const offered = (value: string | null | undefined) =>
      efforts.find((option) => option === value) ?? "";
    return (
      (sameModel(model, this.choice.model) && offered(this.choice.effort)) ||
      (this.isRememberedModel(model) &&
        offered(this.context.initialSelection.effort)) ||
      offered(model?.defaultReasoningEffort) ||
      efforts[0] ||
      ""
    );
  }

  private selectedSpeed() {
    const model = this.selectedModel();
    if (!model) {
      return NORMAL_SPEED;
    }
    if (sameModel(model, this.choice.model) && this.choice.speed !== null) {
      return offeredSpeed(model, this.choice.speed);
    }
    return this.isRememberedModel(model)
      ? offeredSpeed(model, this.context.initialSelection.speed)
      : NORMAL_SPEED;
  }

  private isRememberedModel(model: ModelOption | null) {
    return Boolean(
      model &&
        rememberedModel(this.initialModels(), this.context.initialSelection) ===
          model,
    );
  }

  // The mode a turn would run under, from the list answered for the chosen
  // model: a person's pick, then what the Task or Section last ran under,
  // then the list's own default, passing over any mode the list withholds.
  private selectedPermission() {
    const list = this.answeredPermissionList();
    if (!list) {
      return null;
    }
    const allowed = (mode: string | null | undefined) =>
      list.options.find((option) => option.allowed && option.mode === mode);
    return (
      allowed(this.choice.permissionMode) ??
      allowed(this.context.initialSelection.permissionMode) ??
      allowed(list.defaultMode) ??
      list.options.find((option) => option.allowed) ??
      null
    );
  }

  // The list settled for the chosen model in this directory, answered or
  // refused; nothing while that list is still to come.
  private settledPermissionList() {
    const target = this.permissionTarget();
    return target && this.permissionList?.target.key === target.key
      ? this.permissionList
      : null;
  }

  private answeredPermissionList() {
    const list = this.settledPermissionList();
    return list && !list.error ? list : null;
  }

  private permissionTarget(): PermissionTarget | null {
    const model = this.selectedModel();
    if (!model) {
      return null;
    }
    const cwd = cleanLogicalPath(this.context.cwd || ".");
    return {
      cwd,
      provider: model.provider,
      model: model.model,
      key: JSON.stringify([cwd, model.provider, model.model]),
    };
  }

  // A Task that already belongs to an agent cannot change a mode the catalog
  // says is taken only when the conversation starts. Whether that is so is
  // the agent's, not one model's, so the last list answered says so while
  // another model's list is on its way. A new Task has no provider yet, so
  // the same catalog still lets the mode be chosen.
  private permissionFixed() {
    return (
      Boolean(this.context.provider) &&
      Boolean(this.permissionList?.fixedWhenConversationStarts)
    );
  }

  // Why no model can be chosen once the model list has settled without one.
  private modelUnavailableReason() {
    if (this.modelError) {
      return errorMessage(this.modelError);
    }
    return (
      this.unavailableAgents.find(
        (agent) => agent.provider === this.context.provider,
      )?.message || translate(copy.noAgentOfferedModel)
    );
  }
}

function createChoice(): Choice {
  return {
    model: null,
    effort: null,
    speed: null,
    permissionMode: null,
  };
}

function createLoadingFeedback(): LoadingFeedback {
  return { timer: null, visible: false };
}

function sameModel(
  option: ModelIdentity | null,
  identity: ModelIdentity | null,
) {
  return Boolean(
    option &&
      identity &&
      option.model === identity.model &&
      (!identity.provider || option.provider === identity.provider),
  );
}

// What a Task or Section remembers names a model, and a Section also names the
// agent offering it. Without the agent, the name counts only when exactly one
// agent offers a model by it.
function rememberedModel(
  offered: ModelOption[],
  { model = "", modelProvider = "" }: TurnOptionsSelection,
) {
  const name = model.trim();
  const agent = modelProvider.trim();
  const matches = name
    ? offered.filter(
        (option) =>
          option.model === name && (!agent || option.provider === agent),
      )
    : [];
  return matches.length === 1 ? matches[0] : null;
}

// A speed the model offers, or NORMAL_SPEED in its place.
function offeredSpeed(model: ModelOption, speed = "") {
  return model.speeds.some((option) => option.id === speed)
    ? speed
    : NORMAL_SPEED;
}

function sameSelection(
  left: TurnOptionsSelection,
  right: TurnOptionsSelection,
) {
  return (
    [
      "provider",
      "modelProvider",
      "model",
      "effort",
      "speed",
      "permissionMode",
    ] as const
  ).every((key) => (left[key] ?? "") === (right[key] ?? ""));
}

function errorMessage(error: unknown) {
  return (
    (error instanceof Error ? error.message.trim() : "") ||
    translate(copy.requestFailed)
  );
}

function modelOptions(response: AgentModels): ModelOption[] {
  return response.models.flatMap((model) => {
    const value = model.model.trim();
    const provider = model.provider.trim();
    return value && provider
      ? [
          {
            provider,
            model: value,
            displayName: model.displayName.trim(),
            isDefault: model.isDefault,
            defaultReasoningEffort: (model.defaultEffort ?? "").trim(),
            supportedReasoningEfforts: model.efforts
              .map((effort) => effort.trim())
              .filter(Boolean),
            speeds: model.speeds.flatMap((speed) => {
              const id = speed.id.trim();
              const name = speed.name.trim();
              return id && name ? [{ id, name }] : [];
            }),
          },
        ]
      : [];
  });
}

function unavailableAgents(response: AgentModels): UnavailableAgent[] {
  return response.unavailable
    .map((agent) => ({
      provider: agent.provider.trim(),
      message: agent.message.trim(),
    }))
    .filter((agent) => agent.provider);
}

function permissionModes(response: AgentPermissionModes) {
  return {
    options: response.options.flatMap((option): PermissionOption[] => {
      const mode = option.mode.trim();
      return mode
        ? [
            {
              mode,
              label: option.label.trim(),
              description: option.description.trim(),
              allowed: option.allowed,
              unavailableReason: (option.unavailableReason ?? "").trim(),
              dangerous: option.dangerous,
            },
          ]
        : [];
    }),
    defaultMode: response.defaultMode.trim(),
    fixedWhenConversationStarts: response.fixedWhenConversationStarts,
  };
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-task-turn-options": CaffoldTaskTurnOptions;
  }

  interface HTMLElementEventMap {
    "caffold:task-turn-options-change": CustomEvent<TurnOptionsSnapshot>;
    "caffold:task-turn-options-handoff": CustomEvent<TurnOptionsHandoffIntent>;
  }
}
