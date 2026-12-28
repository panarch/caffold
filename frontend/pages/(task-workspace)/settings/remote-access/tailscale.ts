import { getTailscaleStatus, setTailscaleServe } from "#app/api.js";
import { localizedError, message as translate } from "#app/localization.js";
import { copy } from "./tailscale.locale.js";

export type TailscaleState =
  | "notInstalled"
  | "disconnected"
  | "serveOff"
  | "configuring"
  | "disabling"
  | "ready"
  | "unavailable"
  | "failed";

const PREVIEW_STATES = [
  "off",
  "ready",
  "conflict",
  "failed",
  "localUnavailable",
] as const;

export interface TailscaleStatus {
  state: TailscaleState;
  reasonCode: string;
  diagnosticMessage: string;
  /** What the server logged about the failure behind this status. */
  failureDetail: string;
  tailnetUrl: string | null;
  canManage: boolean;
  preview?: (typeof PREVIEW_STATES)[number];
}

export interface TailscaleSnapshot {
  status: TailscaleStatus | null;
  statusFresh: boolean;
  busy: boolean;
  message: string;
  retryIntent: "refresh" | "enable" | "disable" | null;
}

const STATES = new Set<string>([
  "notInstalled",
  "disconnected",
  "serveOff",
  "configuring",
  "disabling",
  "ready",
  "unavailable",
  "failed",
]);
const TRANSITION_STATES = new Set<string>(["configuring", "disabling"]);
const POLL_INTERVAL_MS = 750;

const PHASES = Object.freeze({
  INACTIVE: "inactive",
  IDLE: "idle",
  REFRESHING: "refreshing",
  MUTATING: "mutating",
  POLLING: "polling",
} as const);
type Phase = (typeof PHASES)[keyof typeof PHASES];
const PHASE_EDGES = new Map<Phase, Set<Phase>>([
  [PHASES.INACTIVE, new Set([PHASES.REFRESHING])],
  [PHASES.IDLE, new Set([PHASES.REFRESHING, PHASES.MUTATING, PHASES.INACTIVE])],
  [PHASES.REFRESHING, new Set([PHASES.IDLE, PHASES.POLLING, PHASES.INACTIVE])],
  [PHASES.MUTATING, new Set([PHASES.IDLE, PHASES.POLLING, PHASES.INACTIVE])],
  [PHASES.POLLING, new Set([PHASES.REFRESHING, PHASES.INACTIVE])],
]);

export class TailscaleLifecycle {
  private readonly load: () => Promise<unknown>;
  private readonly update: (enabled: boolean) => Promise<unknown>;
  private readonly onChange: (snapshot: TailscaleSnapshot) => void;
  private readonly schedule: (callback: () => void, delay: number) => number;
  private readonly cancel: (timer: number) => void;

  private active = false;
  private operation = 0;
  private pollTimer: number | null = null;
  phase: Phase = PHASES.INACTIVE;
  private status: TailscaleStatus | null = null;
  private statusFresh = false;
  private message = "";
  private retryIntent: TailscaleSnapshot["retryIntent"] = null;
  snapshot: TailscaleSnapshot;

  constructor({
    load = getTailscaleStatus,
    update = setTailscaleServe,
    onChange = () => {},
    schedule = window.setTimeout.bind(window),
    cancel = window.clearTimeout.bind(window),
  }: {
    load?: () => Promise<unknown>;
    update?: (enabled: boolean) => Promise<unknown>;
    onChange?: (snapshot: TailscaleSnapshot) => void;
    schedule?: (callback: () => void, delay: number) => number;
    cancel?: (timer: number) => void;
  } = {}) {
    this.load = load;
    this.update = update;
    this.onChange = onChange;
    this.schedule = schedule;
    this.cancel = cancel;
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
    this.clearPoll();
    this.transition(PHASES.INACTIVE);
  }

  async refresh() {
    if (
      !this.active ||
      this.phase === PHASES.REFRESHING ||
      this.phase === PHASES.MUTATING
    )
      return;
    const operation = ++this.operation;
    this.clearPoll();
    this.transition(PHASES.REFRESHING);
    this.message = "";
    this.retryIntent = null;
    this.publish();
    try {
      const status = normalizeTailscaleStatus(await this.load());
      if (!this.isCurrent(operation, PHASES.REFRESHING)) return;
      this.acceptStatus(status);
      this.finishCanonicalRequest(status);
    } catch (error) {
      if (!this.isCurrent(operation, PHASES.REFRESHING)) return;
      this.statusFresh = false;
      this.message =
        (error as Error | null)?.message ??
        translate(copy.remoteAccessStatusCouldNotBeLoaded);
      this.retryIntent = "refresh";
      if (TRANSITION_STATES.has(this.status?.state ?? "")) {
        this.transition(PHASES.POLLING);
        this.publish();
        this.scheduleCanonicalPoll();
      } else {
        this.transition(PHASES.IDLE);
        this.publish();
      }
    }
  }

  async setEnabled(enabled: boolean) {
    const current = this.status;
    if (
      !this.active ||
      this.phase !== PHASES.IDLE ||
      !this.statusFresh ||
      !current?.canManage
    )
      return;
    const allowed = enabled
      ? ["serveOff", "failed"].includes(current.state) ||
        (current.state === "ready" &&
          !!current.preview &&
          current.preview !== "ready")
      : ["ready", "failed"].includes(current.state) ||
        current.preview === "ready";
    if (!allowed) return;

    const operation = ++this.operation;
    this.clearPoll();
    this.transition(PHASES.MUTATING);
    this.message = "";
    this.retryIntent = null;
    this.publish();

    try {
      const update = this.update(enabled);
      this.scheduleMutationPoll(operation);
      const status = normalizeTailscaleStatus(await update);
      if (!this.isCurrent(operation, PHASES.MUTATING)) return;
      this.clearPoll();
      this.acceptStatus(status);
      this.finishCanonicalRequest(status);
    } catch (error) {
      if (!this.isCurrent(operation, PHASES.MUTATING)) return;
      this.clearPoll();
      this.statusFresh = false;
      this.message =
        (error as Error | null)?.message ??
        translate(copy.tailscaleServeCouldNotBeUpdated);
      this.retryIntent = enabled ? "enable" : "disable";
      this.transition(PHASES.POLLING);
      this.publish();
      this.scheduleCanonicalPoll();
    }
  }

  retry() {
    if (!this.active || this.phase !== PHASES.IDLE) return;
    if (this.retryIntent === "enable") return this.setEnabled(true);
    if (this.retryIntent === "disable") return this.setEnabled(false);
    if (this.retryIntent === "refresh") return this.refresh();

    const reason = this.status?.reasonCode ?? "";
    const canManage = this.statusFresh && this.status?.canManage === true;
    if (canManage && reason.startsWith("serveDisable")) {
      return this.setEnabled(false);
    }
    if (
      canManage &&
      this.status?.state === "ready" &&
      this.status.preview &&
      this.status.preview !== "ready"
    )
      return this.setEnabled(true);
    if (canManage && reason.startsWith("serveEnable")) {
      return this.setEnabled(true);
    }
    return this.refresh();
  }

  private acceptStatus(status: TailscaleStatus) {
    this.status = status;
    this.statusFresh = true;
    this.message = "";
    this.retryIntent = null;
  }

  private finishCanonicalRequest(status: TailscaleStatus) {
    if (TRANSITION_STATES.has(status.state)) {
      this.transition(PHASES.POLLING);
      this.publish();
      this.scheduleCanonicalPoll();
      return;
    }
    this.transition(PHASES.IDLE);
    this.publish();
  }

  private scheduleCanonicalPoll() {
    if (!this.active || this.phase !== PHASES.POLLING) return;
    this.pollTimer = this.schedule(() => {
      this.pollTimer = null;
      void this.refresh();
    }, POLL_INTERVAL_MS);
  }

  private scheduleMutationPoll(operation: number) {
    if (!this.isCurrent(operation, PHASES.MUTATING)) return;
    this.pollTimer = this.schedule(() => {
      this.pollTimer = null;
      void this.pollMutation(operation);
    }, POLL_INTERVAL_MS);
  }

  private async pollMutation(operation: number) {
    if (!this.isCurrent(operation, PHASES.MUTATING)) return;
    try {
      const status = normalizeTailscaleStatus(await this.load());
      if (!this.isCurrent(operation, PHASES.MUTATING)) return;
      this.acceptStatus(status);
      this.publish();
    } catch {
      if (!this.isCurrent(operation, PHASES.MUTATING)) return;
    }
    this.scheduleMutationPoll(operation);
  }

  private clearPoll() {
    if (this.pollTimer !== null) {
      this.cancel(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private transition(next: Phase) {
    if (next === this.phase) return;
    if (!PHASE_EDGES.get(this.phase)?.has(next)) {
      throw new Error(
        `Invalid Tailscale lifecycle transition: ${this.phase} -> ${next}`,
      );
    }
    this.phase = next;
  }

  private currentSnapshot(): TailscaleSnapshot {
    return {
      status: this.status,
      statusFresh: this.statusFresh,
      busy: this.phase !== PHASES.INACTIVE && this.phase !== PHASES.IDLE,
      message: this.message,
      retryIntent: this.retryIntent,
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

export function normalizeTailscaleStatus(payload: unknown): TailscaleStatus {
  const value = payload as Record<string, unknown> | null;
  if (!value || typeof value !== "object" || !STATES.has(`${value.state}`)) {
    throw localizedError(copy.caffoldReturnedInvalidTailscaleStatus);
  }
  const preview = PREVIEW_STATES.find((state) => state === value.preview);
  if (value.preview !== undefined && preview === undefined) {
    throw localizedError(copy.caffoldReturnedInvalidTailscaleStatus);
  }

  const tailnetUrl =
    value.tailnetUrl === null || value.tailnetUrl === undefined
      ? null
      : canonicalTailnetUrl(value.tailnetUrl);
  if (value.state === "ready" && !tailnetUrl) {
    throw localizedError(copy.caffoldReturnedReadyStatusWithoutTailnetURL);
  }
  return {
    state: value.state as TailscaleState,
    reasonCode:
      typeof value.reasonCode === "string" ? value.reasonCode : "unknown",
    diagnosticMessage:
      typeof value.diagnosticMessage === "string"
        ? value.diagnosticMessage
        : translate(copy.tailscaleStatusUnavailable),
    failureDetail:
      typeof value.failureDetail === "string" ? value.failureDetail : "",
    tailnetUrl,
    canManage: value.canManage === true,
    ...(preview && { preview }),
  };
}

export function canonicalTailnetUrl(value: unknown) {
  if (typeof value !== "string") {
    throw localizedError(copy.caffoldReturnedInvalidTailnetURL);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw localizedError(copy.caffoldReturnedInvalidTailnetURL);
  }
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    !host.endsWith(".ts.net") ||
    host.length <= ".ts.net".length ||
    url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.href !== value
  ) {
    throw localizedError(copy.caffoldReturnedInvalidTailnetURL);
  }
  return value;
}

export function tailscaleQrCodeUrl(value: string) {
  const url = canonicalTailnetUrl(value);
  return `/api/tailscale/qr.svg?${new URLSearchParams({ url })}`;
}
