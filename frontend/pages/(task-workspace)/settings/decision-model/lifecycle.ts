import {
  getDecisionModelSettings,
  removeDecisionModelKey,
  saveDecisionModelCriteria,
  selectDecisionModelProvider,
  storeDecisionModelKey,
} from "#app/api.js";
import {
  directionalValue,
  displayFailure,
  type LocalizedText,
  localizedError,
} from "#app/localization.js";
import { copy } from "./lifecycle.locale.js";

export const DECISION_MODEL_PROVIDERS = Object.freeze([
  "jev",
  "openai",
] as const);

export type DecisionModelProvider = (typeof DECISION_MODEL_PROVIDERS)[number];

export interface DecisionModelProviderSettings {
  keyConfigured: boolean;
}

export interface DecisionModelSettings {
  selected: DecisionModelProvider;
  criteria: string;
  jev: DecisionModelProviderSettings;
  openai: DecisionModelProviderSettings;
}

export interface DecisionModelSettingsSnapshot {
  settings: DecisionModelSettings | null;
  fresh: boolean;
  busy: boolean;
  retry: boolean;
  message: string;
  /** Why the server refused the last extra rules, shown beside the rules. */
  criteriaMessage: string;
  /** What went wrong with the last key change, shown in the key's dialog. */
  keyMessage: string;
}

// Where a failure is shown. One that leaves the settings out of date is the
// page's to show, and a key's dialog shows its own as well.
type FailurePlace = "page" | "criteria" | "key";

const PHASES = Object.freeze({
  INACTIVE: "inactive",
  LOADING: "loading",
  IDLE: "idle",
  MUTATING: "mutating",
} as const);
type Phase = (typeof PHASES)[keyof typeof PHASES];
const PHASE_EDGES = new Map<Phase, Set<Phase>>([
  [PHASES.INACTIVE, new Set([PHASES.LOADING])],
  [PHASES.LOADING, new Set([PHASES.IDLE, PHASES.INACTIVE])],
  [PHASES.IDLE, new Set([PHASES.LOADING, PHASES.MUTATING, PHASES.INACTIVE])],
  [PHASES.MUTATING, new Set([PHASES.IDLE, PHASES.INACTIVE])],
]);

/**
 * Sequences Settings → Approval Model reads and changes. The server owns the
 * choice, the keys, and the rules, and tries a key as it saves it; this owner
 * only decides which request is the current one.
 */
export class DecisionModelSettingsLifecycle {
  private readonly requests: {
    load: () => Promise<unknown>;
    selectProvider: (provider: string) => Promise<unknown>;
    saveCriteria: (criteria: string) => Promise<unknown>;
    storeKey: (provider: string, key: string) => Promise<unknown>;
    removeKey: (provider: string) => Promise<unknown>;
  };
  private readonly onChange: (snapshot: DecisionModelSettingsSnapshot) => void;
  private active = false;
  private operation = 0;
  phase: Phase = PHASES.INACTIVE;
  private settings: DecisionModelSettings | null = null;
  private fresh = false;
  private failure: Pick<Error, "message"> | null = null;
  private failurePlace: FailurePlace = "page";
  snapshot: DecisionModelSettingsSnapshot;

  constructor({
    load = getDecisionModelSettings,
    selectProvider = selectDecisionModelProvider,
    saveCriteria = saveDecisionModelCriteria,
    storeKey = storeDecisionModelKey,
    removeKey = removeDecisionModelKey,
    onChange = () => {},
  }: {
    load?: () => Promise<unknown>;
    selectProvider?: (provider: string) => Promise<unknown>;
    saveCriteria?: (criteria: string) => Promise<unknown>;
    storeKey?: (provider: string, key: string) => Promise<unknown>;
    removeKey?: (provider: string) => Promise<unknown>;
    onChange?: (snapshot: DecisionModelSettingsSnapshot) => void;
  } = {}) {
    this.requests = { load, selectProvider, saveCriteria, storeKey, removeKey };
    this.onChange = onChange;
    this.snapshot = this.currentSnapshot();
  }

  activate() {
    if (this.active) return;
    this.active = true;
    void this.refresh();
  }

  deactivate() {
    if (!this.active) return;
    this.active = false;
    this.operation += 1;
    this.transition(PHASES.INACTIVE);
  }

  async refresh() {
    if (
      !this.active ||
      (this.phase !== PHASES.INACTIVE && this.phase !== PHASES.IDLE)
    )
      return;

    const operation = ++this.operation;
    this.transition(PHASES.LOADING);
    this.failure = null;
    this.publish();
    try {
      const settings = normalizeDecisionModelSettings(
        await this.requests.load(),
      );
      if (!this.isCurrent(operation, PHASES.LOADING)) return;
      this.accept(settings);
      this.transition(PHASES.IDLE);
      this.publish();
    } catch (error) {
      if (!this.isCurrent(operation, PHASES.LOADING)) return;
      this.fresh = false;
      this.fail(error, copy.decisionModelSettingsCouldNotBeLoaded);
      this.transition(PHASES.IDLE);
      this.publish();
    }
  }

  selectProvider(provider: string) {
    if (provider === this.settings?.selected) return Promise.resolve(false);
    return this.mutate(
      () => this.requests.selectProvider(provider),
      copy.decisionModelCouldNotBeChosen,
    );
  }

  saveCriteria(criteria: string) {
    return this.mutate(
      () => this.requests.saveCriteria(criteria),
      copy.rulesCouldNotBeSaved,
      "criteria",
    );
  }

  /** A key the server saved and could not use leaves `keyMessage` saying so. */
  storeKey(provider: string, key: string) {
    return this.mutate(
      () => this.requests.storeKey(provider, key),
      copy.aPIKeyCouldNotBeSaved,
      "key",
    );
  }

  removeKey(provider: string) {
    return this.mutate(
      () => this.requests.removeKey(provider),
      copy.aPIKeyCouldNotBeRemoved,
      "key",
    );
  }

  /** The key's dialog closed, and what it said about a key goes with it. */
  dismissKeyFailure() {
    if (this.failurePlace !== "key" || !this.failure) return;
    if (this.fresh) this.failure = null;
    this.failurePlace = "page";
    this.publish();
  }

  /**
   * Resolves `true` only when the server accepted the change. Settings that
   * are no longer current lock every change but a key's: its dialog is still
   * open, and the answer to another try brings them up to date.
   */
  private async mutate(
    request: () => Promise<unknown>,
    failureMessage: LocalizedText,
    place: FailurePlace = "page",
  ) {
    const known = place === "key" ? this.settings !== null : this.fresh;
    if (!this.active || !known || this.phase !== PHASES.IDLE) return false;

    const operation = ++this.operation;
    this.transition(PHASES.MUTATING);
    this.failure = null;
    this.publish();
    try {
      const answer = await request();
      const settings = normalizeDecisionModelSettings(answer);
      if (!this.isCurrent(operation, PHASES.MUTATING)) return false;
      this.accept(settings);
      this.reportKeyProblem(answer);
      this.transition(PHASES.IDLE);
      this.publish();
      return true;
    } catch (error) {
      if (!this.isCurrent(operation, PHASES.MUTATING)) return false;
      const status = (error as { status?: number } | null)?.status ?? 0;
      const rejectedByServer = status >= 400 && status < 500;
      if (!rejectedByServer) {
        this.fresh = false;
      }
      this.fail(error, failureMessage, place);
      this.transition(PHASES.IDLE);
      this.publish();
      return false;
    }
  }

  private accept(settings: DecisionModelSettings) {
    this.settings = settings;
    this.fresh = true;
    this.failure = null;
  }

  private fail(
    error: unknown,
    fallback: LocalizedText,
    place: FailurePlace = "page",
  ) {
    this.failure = displayFailure(error, fallback, { allowEmpty: true });
    this.failurePlace = place;
  }

  // Only the answer to saving a key carries what trying it found.
  private reportKeyProblem(answer: unknown) {
    const { keyProblem } = answer as { keyProblem?: string | null };
    if (!keyProblem) return;
    this.failure = localizedError(copy.keySavedButCouldNotBeChecked, {
      reason: directionalValue(keyProblem),
    });
    this.failurePlace = "key";
  }

  private transition(next: Phase) {
    if (next === this.phase) return;
    if (!PHASE_EDGES.get(this.phase)?.has(next)) {
      throw new Error(
        `Invalid approval model settings lifecycle transition: ${this.phase} -> ${next}`,
      );
    }
    this.phase = next;
  }

  private currentSnapshot(): DecisionModelSettingsSnapshot {
    const { failure, failurePlace: place, fresh } = this;
    return {
      settings: this.settings,
      fresh,
      busy: this.phase === PHASES.LOADING || this.phase === PHASES.MUTATING,
      retry: this.phase === PHASES.IDLE && !fresh,
      get message() {
        return place === "page" || !fresh ? (failure?.message ?? "") : "";
      },
      get criteriaMessage() {
        return place === "criteria" && fresh ? (failure?.message ?? "") : "";
      },
      get keyMessage() {
        return place === "key" ? (failure?.message ?? "") : "";
      },
    };
  }

  private publish() {
    this.snapshot = this.currentSnapshot();
    this.onChange(this.snapshot);
  }

  private isCurrent(operation: number, phase: Phase) {
    return this.active && operation === this.operation && this.phase === phase;
  }
}

function normalizeDecisionModelSettings(
  payload: unknown,
): DecisionModelSettings {
  const value = payload as Record<string, unknown> | null;
  const jev = normalizeProviderSettings(value?.jev);
  const openai = normalizeProviderSettings(value?.openai);
  const selected = value?.selected;
  const valid =
    value &&
    typeof value === "object" &&
    DECISION_MODEL_PROVIDERS.includes(selected as DecisionModelProvider) &&
    typeof value.criteria === "string" &&
    jev &&
    openai;
  if (!valid) {
    throw localizedError(copy.caffoldReturnedInvalidDecisionModelSettings);
  }
  return {
    selected: selected as DecisionModelProvider,
    criteria: value.criteria as string,
    jev,
    openai,
  };
}

function normalizeProviderSettings(
  payload: unknown,
): DecisionModelProviderSettings | null {
  const value = payload as Record<string, unknown> | null;
  if (typeof value?.keyConfigured !== "boolean") return null;
  return { keyConfigured: value.keyConfigured };
}
