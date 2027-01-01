import { html } from "lit";
import { customElement } from "lit/decorators.js";
import {
  type ActionHintPull,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  AGENT_PROVIDERS,
  type AgentModels,
  type AgentPermissionModes,
  getAgentEfforts,
  getAgentModels,
  getAgentPermissions,
  type ModelReasoning,
  type ResolvedReasoning,
  type TaskSettingChange,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { message as translate } from "#app/localization.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import {
  OPEN_SETTINGS_EVENT,
  type OpenSettingsDetail,
} from "../../open-settings-event.js";
import { cleanLogicalPath } from "../../task-format.js";
import {
  type CaffoldModelPicker,
  type ModelPickerAgent,
  type ModelPickerOption,
  NORMAL_SPEED,
  type PickerReasoning,
} from "./turn-options/components/model-picker.js";
import { copy } from "./turn-options.locale.js";
import "./turn-options/components/permission-picker.js";
import type {
  CaffoldPermissionPicker,
  PermissionOption,
} from "./turn-options/components/permission-picker.js";

import styles from "./turn-options.css.js";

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
  immediate?: boolean;
  taskId?: string;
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
  immediate: boolean;
  taskId: string;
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
  reasoning: ModelReasoning;
}

// Only a deferred selection has a request lifetime. A settled answer belongs
// to the list entry, while an error stays retryable for just that selection.
type EffortRequest =
  | { phase: "pending"; key: string; controller: AbortController }
  | { phase: "failed"; key: string };

type EffortEvent =
  | "selection"
  | "disconnect"
  | "retry"
  | { controller: AbortController; result: ResolvedReasoning | null };

// What a person picked during this editing lifetime, and null where they
// picked nothing. Everything the control shows is worked out again from this,
// what the Task or Section last ran under, and the lists the agents answered.
interface Choice {
  model: ModelIdentity | null;
  effort: string | null;
  speed: string | null;
  permission: { provider: string; mode: string } | null;
}

// One agent's model list. Each agent is asked on its own, so one that is slow
// to answer holds back only its own list. An answer stays in place while the
// agent is asked again, until the next answer takes its place.
interface AgentModelList {
  provider: string;
  // Nothing yet, the models the agent offers, or why it could not be asked
  // and whether its executable is installed.
  answer:
    | { models: ModelOption[] }
    | { reason: string; installed: boolean }
    | null;
  // The request whose answer is taken up, and 0 while none is on its way.
  requestId: number;
}

// The model on show before a person picks one, and the agent it is still
// waiting on, if any.
interface AutomaticChoice {
  model: ModelOption | null;
  waitingFor: string;
}

// The Task, directory, agent, and model a permission list is asked for.
interface PermissionTarget extends ModelIdentity {
  taskId: string;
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
@customElement("caffold-turn-options")
export class CaffoldTurnOptions extends CaffoldElement {
  static override styles = styles;

  private context: ResolvedContext = {
    immediate: false,
    taskId: "",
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
  private readonly agentLists: AgentModelList[] = AGENT_PROVIDERS.map(
    (provider) => ({ provider, answer: null, requestId: 0 }),
  );
  private modelRequestCount = 0;
  private modelLoadingFeedback = createLoadingFeedback();
  private effortRequest: EffortRequest | null = null;
  private effortLoadingFeedback = createLoadingFeedback();
  // The last permission list answered or refused for its target and the one on its way.
  private permissionList: PermissionList | null = null;
  private permissionRequest: PermissionTarget | null = null;
  private permissionRequestId = 0;
  private permissionLoadingFeedback = createLoadingFeedback();
  private choiceVersion = 0;

  private readonly modelPicker = new DrawnRef<CaffoldModelPicker>(this);
  private readonly permissionPicker = new DrawnRef<CaffoldPermissionPicker>(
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
    this.askAgents({ again: false });
    this.updateEfforts("selection");
    this.requestPermissionList();
    this.followModelLoading();
    this.draw();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener(
      "caffold:decision-model-settings-changed",
      this.reviewerChanged,
    );
    // A list still on its way is asked for again when the control returns.
    for (const list of this.agentLists) {
      list.requestId = 0;
    }
    this.updateEfforts("disconnect");
    this.permissionRequestId += 1;
    this.permissionRequest = null;
    this.endLoadingFeedback(this.modelLoadingFeedback);
    this.endLoadingFeedback(this.permissionLoadingFeedback);
  }

  setContext(context: TurnOptionsContext = {}) {
    const next: ResolvedContext = {
      ...this.context,
      ...context,
      immediate: context.immediate ?? this.context.immediate,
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
      next.immediate !== this.context.immediate ||
      next.taskId !== this.context.taskId ||
      next.cwd !== this.context.cwd ||
      next.locked !== this.context.locked ||
      next.lockedReason !== this.context.lockedReason ||
      next.placement !== this.context.placement ||
      next.voiceInput !== this.context.voiceInput ||
      next.provider !== this.context.provider ||
      next.allowHandoff !== this.context.allowHandoff ||
      !sameSelection(next.initialSelection, this.context.initialSelection);

    this.applyContext(next);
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
    this.applyContext({
      immediate: Boolean(context.immediate),
      taskId: context.taskId ?? "",
      cwd: cleanLogicalPath(context.cwd ?? this.context.cwd),
      initialSelection: { ...context.initialSelection },
      locked: Boolean(context.locked),
      lockedReason: `${context.lockedReason ?? ""}`,
      placement: context.placement === "above" ? "above" : "below",
      provider: (context.provider ?? "").trim(),
      allowHandoff: Boolean(context.allowHandoff),
      voiceInput: Boolean(context.voiceInput),
    });
    this.hidePopovers();
    this.reconcile();
  }

  private applyContext(next: ResolvedContext) {
    // An agent can offer different choices for each Task and its active model.
    if (
      next.taskId !== this.context.taskId ||
      (next.taskId &&
        next.initialSelection.model !== this.context.initialSelection.model)
    ) {
      for (const list of this.agentLists) {
        list.requestId = 0;
        list.answer = null;
      }
      this.permissionList = null;
    }
    this.context = next;
    if (this.isConnected) this.askAgents({ again: false });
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

  // A deferred entry is unresolved even after a failed lookup. Only a
  // confirmed answer can establish that a model offers no adjustment.
  readyForSubmission() {
    const model = this.selectedModel();
    return (
      model !== null &&
      model.reasoning.type !== "deferred" &&
      Boolean(this.selectedPermission())
    );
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
    if (this.saved) return;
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
      this.choice.permission = {
        provider: options.provider || this.selectedModel()?.provider || "",
        mode: options.permissionMode,
      };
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
      permissionExplicit: Boolean(this.pickedPermission()),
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
          <caffold-model-picker
            ${drawn(this.modelPicker)}
            class="task-model-picker"
            @caffold:model-picker-intent=${this.handleModelIntent}
          ></caffold-model-picker>
          <caffold-permission-picker
            ${drawn(this.permissionPicker)}
            class="task-permission-picker"
            ?hidden=${!this.selectedModel()}
            @caffold:permission-picker-select=${this.handlePermissionSelect}
          ></caffold-permission-picker>
        </div>
      </div>
    `;
  }

  override updated() {
    const { provider, locked, lockedReason, placement, voiceInput } =
      this.context;
    this.toggleAttribute("data-voice-input", voiceInput);

    const selected = this.selectedModel();
    const { waitingFor } = this.automaticChoice();
    this.modelPicker.value?.setSnapshot({
      offered: this.offeredModels(),
      agents: this.listedAgents().map(pickerAgent),
      noAgentInstalled: this.noAgentInstalled(),
      browse: selected?.provider ?? waitingFor,
      selected: selected
        ? {
            ...selected,
            reasoning: this.pickerReasoning(selected),
            speed: this.selectedSpeed(),
          }
        : null,
      provider,
      showLoading: this.modelLoadingFeedback.visible,
      unavailableReason:
        selected || waitingFor ? "" : this.modelUnavailableReason(),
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
    event: HTMLElementEventMap["caffold:model-picker-intent"],
  ) {
    if (this.context.locked) {
      return;
    }
    const intent = event.detail;
    switch (intent.type) {
      case "open":
        this.askAgents({ again: true });
        break;
      case "model":
        this.selectModel(intent.model, intent.provider);
        break;
      case "retry-efforts":
        this.updateEfforts("retry");
        this.reconcile();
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
      case "settings":
        this.openSettings(intent.provider);
        break;
    }
  }

  private handlePermissionSelect(
    event: HTMLElementEventMap["caffold:permission-picker-select"],
  ) {
    if (this.context.locked || this.permissionFixed()) {
      return;
    }
    const mode = event.detail;
    const list = this.answeredPermissionList();
    if (
      !list?.options.some((option) => option.mode === mode && option.allowed)
    ) {
      return;
    }
    if (this.requestSetting("permissionMode", mode)) return;
    this.choiceVersion += 1;
    this.choice.permission = { provider: list.target.provider, mode };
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
    if (this.requestSetting("model", model.model)) return;
    this.chooseModel(model);
    this.reconcile();
  }

  private selectEffort(effort: string) {
    const model = this.selectedModel();
    if (
      model?.reasoning.type !== "available" ||
      !model.reasoning.levels.includes(effort)
    ) {
      return;
    }

    if (this.requestSetting("effort", effort)) return;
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
    if (this.requestSetting("speed", speed)) return;
    this.chooseModel(model);
    this.choiceVersion += 1;
    this.choice.speed = offeredSpeed(model, speed);
    this.reconcile();
  }

  // An open conversation displays the server's choices. Drafts keep local picks until send.
  private get saved() {
    return this.context.immediate ? this.context.initialSelection : null;
  }

  private requestSetting(field: TaskSettingChange["field"], value: string) {
    const saved = this.saved;
    if (!saved) return false;
    if (saved[field] !== value) {
      this.dispatchEvent(
        new CustomEvent<TaskSettingChange>("caffold:turn-options-setting", {
          bubbles: true,
          composed: true,
          detail: { field, value },
        }),
      );
    }
    return true;
  }

  private requestHandoff(provider: string, opener: HTMLButtonElement | null) {
    if (
      !this.context.allowHandoff ||
      !this.context.provider ||
      provider === this.context.provider ||
      !this.answeredModels().some((option) => option.provider === provider)
    ) {
      return;
    }
    this.hidePopovers();
    this.dispatchEvent(
      new CustomEvent<TurnOptionsHandoffIntent>(
        "caffold:turn-options-handoff",
        {
          bubbles: true,
          composed: true,
          detail: { provider, opener },
        },
      ),
    );
  }

  // Settings is where an agent that could not be asked is set up: its own
  // page, or the first page when no agent is installed.
  private openSettings(provider: string) {
    const offered = provider
      ? this.listedAgents().some(
          (list) =>
            list.provider === provider &&
            list.answer !== null &&
            "reason" in list.answer,
        )
      : this.noAgentInstalled();
    if (!offered) {
      return;
    }
    this.hidePopovers();
    this.dispatchEvent(
      new CustomEvent<OpenSettingsDetail>(OPEN_SETTINGS_EVENT, {
        bubbles: true,
        composed: true,
        detail: { section: provider },
      }),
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
    this.updateEfforts("selection");
    this.requestPermissionList();
    this.followModelLoading();
    this.draw();
    this.emitChange();
  }

  private draw() {
    this.requestUpdate();
    this.performUpdate();
  }

  private emitChange() {
    this.dispatchEvent(
      new CustomEvent<TurnOptionsSnapshot>("caffold:turn-options-change", {
        bubbles: true,
        composed: true,
        detail: this.snapshot(),
      }),
    );
  }

  // An agent that has not answered is asked when the control is shown. An
  // account switch or an agent update changes what the agents offer, so
  // opening the menu asks every agent again. An agent whose list is already on
  // its way is not asked a second time.
  private askAgents({ again }: { again: boolean }) {
    for (const list of this.agentLists) {
      if (list.requestId === 0 && (again || list.answer === null)) {
        void this.askAgent(list);
      }
    }
  }

  private async askAgent(list: AgentModelList) {
    const requestId = ++this.modelRequestCount;
    list.requestId = requestId;
    let answer: AgentModelList["answer"];
    try {
      answer = agentAnswer(
        await getAgentModels(list.provider, this.context.taskId),
      );
    } catch (error) {
      // An unreadable answer is not stood in for by the last list. It says
      // nothing about the installation, so the agent stays listed with why.
      answer = { reason: errorMessage(error), installed: true };
    }

    if (list.requestId !== requestId) {
      return;
    }
    list.requestId = 0;
    list.answer = answer;
    this.reconcile();
  }

  // The closed control shows its spinner only while the model it shows still
  // waits on an agent, and only once that has taken a while.
  private followModelLoading() {
    if (!this.selectedModel() && this.automaticChoice().waitingFor) {
      this.startLoadingFeedback(this.modelLoadingFeedback);
    } else {
      this.endLoadingFeedback(this.modelLoadingFeedback);
    }
  }

  // Idle starts a lookup when selection requires one. Changing targets or
  // disconnecting retires either pending or failed work. A failure on the
  // same target remains until retry. Only the current request can settle.
  private updateEfforts(event: EffortEvent) {
    const model = event === "disconnect" ? null : this.selectedModel();
    const { taskId } = this.context;
    const key =
      model?.reasoning.type === "deferred"
        ? JSON.stringify([taskId, model.provider, model.model])
        : null;
    const request = this.effortRequest;

    if (typeof event === "object") {
      if (
        request?.phase !== "pending" ||
        request.controller !== event.controller ||
        request.key !== key ||
        !model
      ) {
        return;
      }

      this.endLoadingFeedback(this.effortLoadingFeedback);
      if (event.result) {
        model.reasoning = event.result;
        this.effortRequest = null;
      } else {
        this.effortRequest = { phase: "failed", key };
      }
      this.reconcile();
      return;
    }

    if (event === "retry" && request?.phase !== "failed") return;
    if (event === "selection" && request?.key === key) return;

    if (request?.phase === "pending") request.controller.abort();
    this.effortRequest = null;

    if (!key || !model) {
      this.endLoadingFeedback(this.effortLoadingFeedback);
      return;
    }

    const controller = new AbortController();
    this.effortRequest = { phase: "pending", key, controller };
    this.startLoadingFeedback(this.effortLoadingFeedback);
    void this.loadEfforts(model, taskId, controller);
  }

  private async loadEfforts(
    model: ModelIdentity,
    taskId: string,
    controller: AbortController,
  ) {
    let result: ResolvedReasoning | null = null;
    try {
      result = await getAgentEfforts(
        model.provider,
        model.model,
        taskId,
        controller.signal,
      );
    } catch {
      // Leave the selection unresolved so that retry asks for the same model.
    }
    this.updateEfforts({ controller, result });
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
        target.taskId,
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
      return this.answeredModels();
    }
    // An agent that could not be asked leaves its Task with no models rather
    // than with another agent's, which the conversation could not continue in.
    return this.answeredModels().filter(
      (option) => option.provider === provider,
    );
  }

  // Every model the agents have answered with, in the agents' order.
  private answeredModels() {
    return this.agentLists.flatMap(modelsOf);
  }

  // The agents the menu shows. One that answered with no models offers nothing
  // to choose, and one that is not installed is left to Settings, except the
  // Task's own, whose menu would otherwise be empty without a reason.
  private listedAgents() {
    return this.browsableAgents().filter(
      (list) =>
        !list.answer ||
        ("models" in list.answer
          ? list.answer.models.length > 0
          : list.answer.installed || list.provider === this.context.provider),
    );
  }

  // Every agent the menu could list answered that it is not installed.
  private noAgentInstalled() {
    return this.browsableAgents().every(
      (list) =>
        list.provider !== this.context.provider &&
        list.answer !== null &&
        "reason" in list.answer &&
        !list.answer.installed,
    );
  }

  // The agents the menu lists: every agent for a new Task or one that can hand
  // off, otherwise only the Task's own.
  private browsableAgents() {
    const { provider, allowHandoff } = this.context;
    return provider && !allowHandoff
      ? this.agentLists.filter((list) => list.provider === provider)
      : this.agentLists;
  }

  // The agents the model on show may come from before a person picks one, in
  // the agents' order.
  private initialAgents() {
    const { provider } = this.context;
    const preferred = this.context.initialSelection.provider;
    return this.agentLists.filter(
      (list) =>
        (!provider || list.provider === provider) &&
        (!preferred || list.provider === preferred),
    );
  }

  private selectedModel() {
    return (
      this.offeredModels().find((option) =>
        sameModel(option, this.choice.model),
      ) ?? this.automaticChoice().model
    );
  }

  // The model on show before a person picks one: the remembered model, then
  // the first default in the agents' order, then the first model. It is worked
  // out only from agents that have answered. While an agent it depends on is
  // still to answer it waits for that agent, so an answer arriving later
  // never replaces a model already on show.
  private automaticChoice(): AutomaticChoice {
    const remembered = this.rememberedModel();
    if (remembered.waitingFor || remembered.model || this.saved?.model) {
      return remembered;
    }
    const lists = this.initialAgents();
    for (const list of lists) {
      if (!list.answer) {
        return { model: null, waitingFor: list.provider };
      }
      const fallback = modelsOf(list).find((option) => option.isDefault);
      if (fallback) {
        return { model: fallback, waitingFor: "" };
      }
    }
    return { model: lists.flatMap(modelsOf)[0] ?? null, waitingFor: "" };
  }

  // What a Task or Section remembers names a model, and a Section also names
  // the agent offering it. Without the agent, the name counts only when
  // exactly one agent offers a model by it, which is known only once every
  // agent that could has answered.
  private rememberedModel(): AutomaticChoice {
    const { model = "", modelProvider = "" } = this.context.initialSelection;
    const name = model.trim();
    const agent = modelProvider.trim();
    const lists = this.initialAgents().filter(
      (list) => !agent || list.provider === agent,
    );
    const waiting = name ? lists.find((list) => !list.answer) : undefined;
    if (!name || waiting) {
      return { model: null, waitingFor: waiting?.provider ?? "" };
    }
    const matches = lists
      .flatMap(modelsOf)
      .filter((option) => option.model === name);
    return { model: matches.length === 1 ? matches[0] : null, waitingFor: "" };
  }

  private pickerReasoning(model: ModelOption): PickerReasoning {
    switch (model.reasoning.type) {
      case "available":
        return {
          type: "available",
          levels: model.reasoning.levels,
          selected: this.selectedEffort(model) || null,
        };
      case "unsupported":
        return model.reasoning;
      case "deferred":
        return this.effortRequest?.phase === "failed"
          ? { type: "failed" }
          : {
              type: "pending",
              showLoading: this.effortLoadingFeedback.visible,
            };
    }
  }

  // Reasoning and speed belong to the model they were set on: a person's to
  // the model they picked, the remembered ones to the remembered model.
  private selectedEffort(model = this.selectedModel()) {
    if (model?.reasoning.type !== "available") return "";

    const { levels: efforts, defaultLevel } = model.reasoning;
    const offered = (value: string | null | undefined) =>
      efforts.find((option) => option === value) ?? "";
    return (
      (sameModel(model, this.choice.model) && offered(this.choice.effort)) ||
      (this.isRememberedModel(model) &&
        offered(this.context.initialSelection.effort)) ||
      defaultLevel ||
      (!this.saved && efforts[0]) ||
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
    return Boolean(model && this.rememberedModel().model === model);
  }

  private pickedPermission() {
    const choice = this.choice.permission;
    return choice && this.permissionForAgent(choice.mode, choice.provider);
  }

  // Native mode IDs can mean different things to different agents.
  // Only Caffold's own review mode is portable.
  private permissionForAgent(mode?: string, provider?: string) {
    return !provider ||
      mode === "caffold:decides" ||
      provider === this.selectedModel()?.provider
      ? mode
      : null;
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
    const initial = this.context.initialSelection;
    if (this.saved?.permissionMode) {
      return allowed(this.saved.permissionMode) ?? null;
    }
    return (
      allowed(this.pickedPermission()) ??
      allowed(
        this.permissionForAgent(
          initial.permissionMode,
          initial.modelProvider || initial.provider,
        ),
      ) ??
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
    const { taskId, cwd } = this.context;
    return {
      taskId,
      cwd,
      provider: model.provider,
      model: model.model,
      key: JSON.stringify([taskId, cwd, model.provider, model.model]),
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

  // Why no model can be chosen once every agent the control waits on has
  // answered without one: that no agent is installed, or the agent's own
  // reason when the model on show can come from only one agent.
  private modelUnavailableReason() {
    if (this.noAgentInstalled()) {
      return translate(copy.noAgentInstalled);
    }
    const lists = this.initialAgents();
    if (this.saved?.model && lists.some((list) => modelsOf(list).length)) {
      return translate(copy.chooseAnotherModel);
    }
    const answer = lists.length === 1 ? lists[0].answer : null;
    return (
      (answer && "reason" in answer ? answer.reason : "") ||
      translate(copy.noAgentOfferedModel)
    );
  }
}

function modelsOf(list: AgentModelList) {
  return list.answer && "models" in list.answer ? list.answer.models : [];
}

function pickerAgent(list: AgentModelList): ModelPickerAgent {
  if (!list.answer) {
    return { provider: list.provider, state: "pending", reason: "" };
  }
  return "reason" in list.answer
    ? { provider: list.provider, state: "failed", reason: list.answer.reason }
    : { provider: list.provider, state: "answered", reason: "" };
}

function createChoice(): Choice {
  return {
    model: null,
    effort: null,
    speed: null,
    permission: null,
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

// What one agent answered: the models it offers, or why it could not be asked.
function agentAnswer(response: AgentModels): AgentModelList["answer"] {
  if (response.unavailable !== null) {
    return {
      reason: response.unavailable.trim() || translate(copy.requestFailed),
      installed: response.installed,
    };
  }
  return { models: modelOptions(response) };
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
            reasoning: model.reasoning,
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
    "caffold-turn-options": CaffoldTurnOptions;
  }

  interface HTMLElementEventMap {
    "caffold:turn-options-setting": CustomEvent<TaskSettingChange>;
    "caffold:turn-options-change": CustomEvent<TurnOptionsSnapshot>;
    "caffold:turn-options-handoff": CustomEvent<TurnOptionsHandoffIntent>;
  }
}
