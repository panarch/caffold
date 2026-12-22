import { type TaskAbsence, taskAbsence } from "#app/api.js";
import { localizedError } from "#app/localization.js";
import type {
  LiveSubscription,
  LiveSubscriptionListener,
} from "../live-updates.js";
import {
  TASK_TRANSPORT_STATE,
  type TaskTransportState,
} from "../runtime-state.js";
import {
  presentTaskStream,
  TASK_STREAM_EVENT,
  TASK_STREAM_NODE,
  type TaskStreamEvent,
  type TaskStreamNode,
  transitionTaskStream,
} from "./stream/machine.js";
import { copy } from "./stream.locale.js";

const DEFAULT_RETRY_DELAYS_MS = Object.freeze([250, 1_000, 3_000]);
// Once its own retry budget is spent, a stream tries again at these delays;
// the last one repeats.
const DEFAULT_AUTOMATIC_RETRY_DELAYS_MS = Object.freeze([
  5_000, 10_000, 20_000, 30_000,
]);

const NODE = TASK_STREAM_NODE;
const EVENT = TASK_STREAM_EVENT;

// How a recovery ended: reconciled, failed with `error`, or `stale` because a
// newer request took its place.
export interface TaskStreamRecovery {
  ok: boolean;
  stale?: boolean;
  error?: unknown;
  result?: unknown;
}

// What an owner hands its stream: how to subscribe on the gateway, where its
// events and state go, and how it reads canonical state again.
export interface TaskStreamOptions {
  subscribe?:
    | ((
        contextKey: string,
        listener: LiveSubscriptionListener,
      ) => LiveSubscription)
    | null;
  // Each gateway event, with its payload as JSON text, and the subscription it
  // came through.
  onEvent?: (
    type: string,
    event: { data: string },
    contextKey: string,
    metadata: { source: LiveSubscription },
  ) => void;
  onReconcile?: (
    contextKey: string,
    isCurrent: () => boolean,
    metadata?: { recovery?: boolean },
  ) => unknown;
  onStateChange?: (
    state: TaskTransportState,
    previousState: TaskTransportState,
  ) => void;
  // An owner that reads its own bootstrap from the stream says when the
  // stream is ready, in place of a reconcile.
  waitUntilReady?:
    | ((
        contextKey: string,
        isCurrent: () => boolean,
        metadata: { recovery: boolean; source: LiveSubscription },
      ) => unknown)
    | null;
  onConnectionInvalidated?: (source: LiveSubscription) => void;
  onSubjectGone?: (absence: TaskAbsence, contextKey: string) => void;
  retryDelaysMs?: readonly number[];
  automaticRetryDelaysMs?: readonly number[];
}

// The reading of canonical state one subscription shares.
interface Reconciliation {
  generation: number;
  settled: boolean;
  promise: Promise<TaskStreamRecovery> | null;
}

// One owner's Task stream on the workspace gateway; Task List and Task Detail
// each keep one. Owner calls, gateway reports, readiness, reconciliation, and
// timers all enter one control graph (stream/machine.ts). This class runs the
// effects of each accepted transition and publishes the derived transport
// state.
export class TaskStreamLifecycle {
  state: TaskTransportState;
  contextKey: string;
  private subscribe: NonNullable<TaskStreamOptions["subscribe"]> | null;
  private onEvent: NonNullable<TaskStreamOptions["onEvent"]>;
  private onReconcile: NonNullable<TaskStreamOptions["onReconcile"]>;
  private onStateChange: NonNullable<TaskStreamOptions["onStateChange"]>;
  private waitUntilReady: NonNullable<
    TaskStreamOptions["waitUntilReady"]
  > | null;
  private onConnectionInvalidated: NonNullable<
    TaskStreamOptions["onConnectionInvalidated"]
  >;
  private onSubjectGone: NonNullable<TaskStreamOptions["onSubjectGone"]>;
  private retryDelaysMs: number[];
  private automaticRetryDelaysMs: number[];

  private node: TaskStreamNode;
  private source: LiveSubscription | null;
  private generation: number;
  private retryAttempt: number;
  private automaticRetryAttempt: number;
  private hasConnected: boolean;
  private needsReconcile: boolean;
  private skipReconcile: boolean;
  private validating: boolean;
  private reconciliation: Reconciliation | null;
  private reconcileToken: number;
  private prepareToken: number;
  private retryTimer: number | null;
  private queue: TaskStreamEvent[];
  private dispatching: boolean;

  constructor(options: TaskStreamOptions = {}) {
    this.subscribe = options.subscribe ?? null;
    this.onEvent = options.onEvent ?? (() => {});
    this.onReconcile = options.onReconcile ?? (() => Promise.resolve());
    this.onStateChange = options.onStateChange ?? (() => {});
    this.waitUntilReady = options.waitUntilReady ?? null;
    this.onConnectionInvalidated =
      options.onConnectionInvalidated ?? (() => {});
    this.onSubjectGone = options.onSubjectGone ?? (() => {});
    this.retryDelaysMs = [
      ...(options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS),
    ];
    this.automaticRetryDelaysMs = [
      ...(options.automaticRetryDelaysMs ?? DEFAULT_AUTOMATIC_RETRY_DELAYS_MS),
    ];

    this.node = NODE.INACTIVE;
    this.state = TASK_TRANSPORT_STATE.IDLE;
    this.contextKey = "";
    this.source = null;
    this.generation = 0;
    this.retryAttempt = 0;
    this.automaticRetryAttempt = 0;
    this.hasConnected = false;
    this.needsReconcile = false;
    this.skipReconcile = false;
    this.validating = false;
    this.reconciliation = null;
    this.reconcileToken = 0;
    this.prepareToken = 0;
    this.retryTimer = null;
    this.queue = [];
    this.dispatching = false;
  }

  activate(
    contextKey: string | null | undefined,
    { force = false, validating = false } = {},
  ) {
    const nextContextKey = `${contextKey ?? ""}`.trim();
    if (!nextContextKey) {
      this.deactivate();
      return;
    }
    const sameContext = this.contextKey === nextContextKey;
    this.dispatch({
      type: EVENT.ACTIVATE,
      contextKey: nextContextKey,
      sameContext,
      forced: force,
      validating: Boolean(validating && sameContext),
    });
  }

  retry({ reconcile = true } = {}) {
    if (this.contextKey) {
      this.dispatch({ type: EVENT.RETRY, reconcile });
    }
  }

  suspend() {
    if (this.contextKey) {
      this.dispatch({ type: EVENT.SUSPEND });
    }
  }

  // Replaces the subscription and reads canonical state alongside it. The
  // answer is that reading's outcome; a later context, hide, or replacement
  // makes it stale.
  recover(
    contextKey: string | null | undefined = this.contextKey,
  ): Promise<TaskStreamRecovery> {
    const nextContextKey = `${contextKey ?? ""}`.trim();
    if (!nextContextKey || !isVisible()) {
      return Promise.resolve({ ok: false, stale: true });
    }
    const accepted = this.dispatch({
      type: EVENT.RECOVER,
      contextKey: nextContextKey,
      sameContext: this.contextKey === nextContextKey,
    });
    return accepted && this.reconciliation?.promise
      ? this.reconciliation.promise
      : Promise.resolve({ ok: false, stale: true });
  }

  deactivate() {
    this.dispatch({ type: EVENT.DEACTIVATE });
  }

  // The owner learned from another request about this context's subject that
  // it is archived or no longer exists.
  subjectGone(absence: TaskAbsence) {
    if (this.contextKey) {
      this.dispatch({ type: EVENT.SUBJECT_GONE, absence });
    }
  }

  // Events raised while a transition runs its effects wait for it to finish,
  // so every node change passes through one transition at a time.
  private dispatch(event: TaskStreamEvent) {
    if (this.dispatching) {
      this.queue.push(event);
      return false;
    }
    this.dispatching = true;
    let accepted = false;
    try {
      accepted = this.apply(event);
      while (this.queue.length) {
        this.apply(this.queue.shift() as TaskStreamEvent);
      }
    } finally {
      this.dispatching = false;
    }
    return accepted;
  }

  private apply(event: TaskStreamEvent) {
    const previous = this.node;
    const next = transitionTaskStream(previous, event, {
      visible: isVisible(),
      prepares: Boolean(this.waitUntilReady),
      reconcilePending: this.needsReconcile && !this.skipReconcile,
      retryBudgetLeft: Number.isFinite(this.retryDelaysMs[this.retryAttempt]),
    });
    if (next === null) {
      return false;
    }
    this.node = next;
    this.runEffects(previous, event, next);
    this.publish(event, next);
    return true;
  }

  private runEffects(
    previous: TaskStreamNode,
    event: TaskStreamEvent,
    next: TaskStreamNode,
  ) {
    switch (event.type) {
      case EVENT.ACTIVATE:
      case EVENT.RETRY:
      case EVENT.RECOVER:
      case EVENT.RETRY_DUE:
        this.resubscribe(event, next);
        return;
      case EVENT.SUSPEND:
        this.release();
        this.stopWaiting();
        this.needsReconcile = true;
        this.skipReconcile = false;
        this.validating = false;
        return;
      case EVENT.DEACTIVATE:
        this.release();
        this.stopWaiting();
        this.contextKey = "";
        this.hasConnected = false;
        this.needsReconcile = false;
        this.skipReconcile = false;
        this.validating = false;
        this.retryAttempt = 0;
        this.automaticRetryAttempt = 0;
        return;
      case EVENT.CHANNEL_OPENED:
      case EVENT.PREPARED:
        this.hasConnected = true;
        this.enterOpened(next);
        return;
      case EVENT.RECONCILED:
        this.needsReconcile = false;
        if (next === NODE.READY) {
          this.settleReady();
        }
        return;
      case EVENT.RECONCILE_FAILED:
        this.validating = false;
        if (next !== previous) {
          this.fail(next);
        }
        return;
      case EVENT.CHANNEL_FAILED:
      case EVENT.PREPARE_FAILED:
        this.fail(next);
        return;
      case EVENT.GATEWAY_TROUBLE:
      case EVENT.GATEWAY_EXHAUSTED:
        // The gateway keeps the subscription and reopens it on a fresh
        // connection, so it is not released here.
        this.stopWaiting();
        this.needsReconcile = true;
        this.validating = false;
        return;
      case EVENT.SUBJECT_GONE:
        this.release();
        this.stopWaiting();
        this.needsReconcile = false;
        this.skipReconcile = false;
        this.validating = false;
        this.retryAttempt = 0;
        this.automaticRetryAttempt = 0;
        this.onSubjectGone(event.absence, this.contextKey);
        return;
      default:
    }
  }

  private resubscribe(
    event: Extract<
      TaskStreamEvent,
      { type: "activate" | "retry" | "recover" | "retry-due" }
    >,
    next: TaskStreamNode,
  ) {
    this.release();
    this.stopWaiting();
    if (event.type === EVENT.RETRY) {
      this.needsReconcile = true;
      this.skipReconcile = !event.reconcile;
      this.validating = false;
      this.retryAttempt = 0;
      this.automaticRetryAttempt = 0;
    } else if (event.type !== EVENT.RETRY_DUE) {
      this.chooseContext(event);
    }
    if (next === NODE.SUBSCRIBING) {
      this.openSubscription();
    }
    if (event.type === EVENT.RECOVER) {
      this.reconcile();
    }
  }

  private chooseContext({
    type,
    contextKey,
    sameContext,
    forced,
    validating,
  }: Extract<TaskStreamEvent, { type: "activate" | "recover" }>) {
    const recovery = type === EVENT.RECOVER;
    if (!sameContext) {
      this.contextKey = contextKey;
      this.hasConnected = false;
      this.needsReconcile = false;
    } else if (recovery || forced || this.hasConnected || this.needsReconcile) {
      this.needsReconcile = true;
    }
    if (recovery) {
      this.skipReconcile = false;
    }
    this.validating = recovery ? sameContext : Boolean(validating);
    this.retryAttempt = 0;
    this.automaticRetryAttempt = 0;
  }

  private openSubscription() {
    const generation = this.generation;
    const contextKey = this.contextKey;
    if (!this.subscribe) {
      // Without a gateway nothing can ever open, which is the gateway's own
      // exhaustion rather than a failure worth retrying.
      this.queue.push({ type: EVENT.GATEWAY_EXHAUSTED });
      return;
    }

    let source: LiveSubscription | null = null;
    try {
      source = this.subscribe(contextKey, {
        onOpen: () => {
          this.fromGateway(source, generation, { type: EVENT.CHANNEL_OPENED });
        },
        onError: (error, { exhausted = false, physical = false } = {}) => {
          const absence = physical ? null : taskAbsence(error);
          this.fromGateway(
            source,
            generation,
            absence
              ? { type: EVENT.SUBJECT_GONE, absence }
              : {
                  type: !physical
                    ? EVENT.CHANNEL_FAILED
                    : exhausted
                      ? EVENT.GATEWAY_EXHAUSTED
                      : EVENT.GATEWAY_TROUBLE,
                },
          );
        },
        onEvent: (type, payload) => {
          if (this.isCurrent(source, generation)) {
            this.onEvent(
              type,
              { data: JSON.stringify(payload ?? null) },
              contextKey,
              { source: source as LiveSubscription },
            );
          }
        },
        onInvalidated: () => {
          this.fromGateway(source, generation, { type: EVENT.CHANNEL_FAILED });
        },
      });
      if (!source?.close || !source?.retry) {
        throw localizedError(copy.liveSubscriptionDidNotProvideLifecycleHandle);
      }
    } catch {
      this.queue.push({ type: EVENT.CHANNEL_FAILED });
      return;
    }
    this.source = source;
  }

  private enterOpened(next: TaskStreamNode) {
    if (next === NODE.PREPARING) {
      this.prepare();
    } else if (next === NODE.RECONCILING) {
      this.reconcile();
    } else if (next === NODE.READY) {
      this.settleReady();
    }
  }

  private prepare() {
    const token = ++this.prepareToken;
    const source = this.source;
    const generation = this.generation;
    const isCurrent = () =>
      this.prepareToken === token && this.isCurrent(source, generation);
    let readiness: unknown;
    try {
      readiness = this.waitUntilReady?.(this.contextKey, isCurrent, {
        recovery: this.needsReconcile,
        source: source as LiveSubscription,
      });
    } catch (error) {
      readiness = Promise.reject(error);
    }
    Promise.resolve(readiness).then(
      (ready) => {
        if (isCurrent()) {
          this.dispatch({
            type: ready === false ? EVENT.PREPARE_FAILED : EVENT.PREPARED,
          });
        }
      },
      () => {
        if (isCurrent()) {
          this.dispatch({ type: EVENT.PREPARE_FAILED });
        }
      },
    );
  }

  // One reading of canonical state per subscription: the one recovery starts
  // alongside the subscription is shared with the opened channel.
  private reconcile() {
    if (
      this.reconciliation?.generation === this.generation &&
      !this.reconciliation.settled
    ) {
      return;
    }

    const token = ++this.reconcileToken;
    const generation = this.generation;
    const isCurrent = () =>
      this.reconcileToken === token && this.generation === generation;
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(
        this.onReconcile(this.contextKey, isCurrent, { recovery: true }),
      );
    } catch (error) {
      pending = Promise.reject(error);
    }

    const reconciliation: Reconciliation = {
      generation,
      settled: false,
      promise: null,
    };
    reconciliation.promise = pending
      .then(
        (result) =>
          result === false
            ? {
                ok: false,
                error: localizedError(copy.taskStreamReconciliationFailed),
              }
            : { ok: true, result },
        (error) => ({ ok: false, error }),
      )
      .then((outcome): TaskStreamRecovery => {
        if (!isCurrent()) {
          return { ok: false, stale: true };
        }
        reconciliation.settled = true;
        this.dispatch({
          type: outcome.ok ? EVENT.RECONCILED : EVENT.RECONCILE_FAILED,
        });
        return outcome;
      });
    this.reconciliation = reconciliation;
  }

  private settleReady() {
    this.retryAttempt = 0;
    this.automaticRetryAttempt = 0;
    this.needsReconcile = false;
    this.skipReconcile = false;
    this.validating = false;
  }

  private fail(next: TaskStreamNode) {
    this.release();
    this.stopWaiting();
    this.needsReconcile = true;
    this.validating = false;

    if (next === NODE.UNAVAILABLE) {
      this.waitToRetry();
      return;
    }
    if (next !== NODE.BACKING_OFF) {
      return;
    }
    const delayMs = this.retryDelaysMs[this.retryAttempt];
    this.retryAttempt += 1;
    const generation = this.generation;
    this.retryTimer = window.setTimeout(
      () => {
        this.retryTimer = null;
        if (this.generation === generation) {
          this.dispatch({ type: EVENT.RETRY_DUE });
        }
      },
      Math.max(0, delayMs),
    );
  }

  // A stream that spent its own retry budget tries again while the page is
  // visible, each time after a longer delay up to the last one.
  private waitToRetry() {
    const delays = this.automaticRetryDelaysMs;
    const delayMs =
      delays[Math.min(this.automaticRetryAttempt, delays.length - 1)];
    if (!Number.isFinite(delayMs) || !isVisible()) {
      return;
    }
    this.automaticRetryAttempt += 1;
    const generation = this.generation;
    this.retryTimer = window.setTimeout(
      () => {
        this.retryTimer = null;
        if (this.generation === generation && isVisible()) {
          this.dispatch({ type: EVENT.RETRY_DUE });
        }
      },
      Math.max(0, delayMs),
    );
  }

  // Releases the current subscription; anything it still delivers is stale.
  private release() {
    const source = this.source;
    this.source = null;
    this.generation += 1;
    if (source) {
      source.close();
      this.onConnectionInvalidated(source);
    }
  }

  // Stops timers and makes in-flight reconciliation and preparation stale.
  private stopWaiting() {
    window.clearTimeout(this.retryTimer ?? undefined);
    this.retryTimer = null;
    this.reconcileToken += 1;
    this.prepareToken += 1;
    this.reconciliation = null;
  }

  private fromGateway(
    source: LiveSubscription | null,
    generation: number,
    event: TaskStreamEvent,
  ) {
    if (this.isCurrent(source, generation)) {
      this.dispatch(event);
    }
  }

  private isCurrent(source: LiveSubscription | null, generation: number) {
    return this.source === source && this.generation === generation;
  }

  // An owner that suspends or deactivates its own stream already knows; the
  // idle state is recorded without telling it again.
  private publish(event: TaskStreamEvent, next: TaskStreamNode) {
    const state = presentTaskStream(next, {
      validating: this.validating,
      needsReconcile: this.needsReconcile,
    });
    if (state === this.state) {
      return;
    }
    const previousState = this.state;
    this.state = state;
    const ownerIdled =
      state === TASK_TRANSPORT_STATE.IDLE &&
      (
        [
          EVENT.SUSPEND,
          EVENT.DEACTIVATE,
          EVENT.ACTIVATE,
          EVENT.RETRY,
        ] as string[]
      ).includes(event.type);
    if (!ownerIdled) {
      this.onStateChange(state, previousState);
    }
  }
}

function isVisible() {
  return document.visibilityState === "visible";
}
