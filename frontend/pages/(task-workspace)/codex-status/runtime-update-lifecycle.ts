import type { CodexStatus, CodexUpdateOutcome } from "#app/api.js";
import { message } from "#app/localization.js";
import type { CodexRuntimeRequestState } from "./model.js";
import { copy } from "./runtime-update-lifecycle.locale.js";

const IDLE_UPDATE_STATE = Object.freeze({
  state: "idle",
  message: "",
});

interface RuntimeUpdateOptions {
  onStateChange?: (state: CodexRuntimeRequestState) => void;
  refreshStatus: () => Promise<CodexStatus | null>;
  updateRuntime: () => Promise<CodexUpdateOutcome>;
}

export class CodexRuntimeUpdateLifecycle {
  private readonly onStateChange: RuntimeUpdateOptions["onStateChange"];
  private readonly refreshStatus: RuntimeUpdateOptions["refreshStatus"];
  private readonly updateRuntime: RuntimeUpdateOptions["updateRuntime"];
  private active = false;
  private requestId = 0;
  private pendingRequest: Promise<CodexUpdateOutcome | null> | null = null;
  private stateValue: CodexRuntimeRequestState = IDLE_UPDATE_STATE;

  constructor({
    onStateChange,
    refreshStatus,
    updateRuntime,
  }: RuntimeUpdateOptions) {
    this.onStateChange = onStateChange;
    this.refreshStatus = refreshStatus;
    this.updateRuntime = updateRuntime;
  }

  connect() {
    this.active = true;
  }

  disconnect() {
    this.active = false;
    this.requestId += 1;
    this.pendingRequest = null;
    this.setState(IDLE_UPDATE_STATE);
  }

  snapshot() {
    return this.stateValue;
  }

  reset() {
    if (!this.pendingRequest) {
      this.setState(IDLE_UPDATE_STATE);
    }
  }

  update(): Promise<CodexUpdateOutcome | null> {
    if (!this.active) {
      return Promise.resolve(null);
    }
    if (this.pendingRequest) {
      return this.pendingRequest;
    }

    const requestId = ++this.requestId;
    this.setState({ state: "updating", message: "" });
    const request = this.runUpdate(requestId);
    this.pendingRequest = request;
    return request;
  }

  private async runUpdate(
    requestId: number,
  ): Promise<CodexUpdateOutcome | null> {
    let outcome: CodexUpdateOutcome | null = null;
    try {
      outcome = await this.updateRuntime();
      if (!this.isCurrent(requestId)) {
        return null;
      }

      this.setState({ state: "refreshing", message: "" });
      await this.refreshStatus();
      if (!this.isCurrent(requestId)) {
        return null;
      }

      this.setState({
        state: outcome?.status === "unsupported" ? "failed" : "succeeded",
        get message() {
          return outcomeMessage(outcome);
        },
      });
      return outcome;
    } catch (error) {
      if (!this.isCurrent(requestId)) {
        return null;
      }
      this.setState({
        state: "failed",
        get message() {
          const detail = error instanceof Error ? error.message : String(error);
          return outcome
            ? message(copy.outcomeReadinessCouldNotBeRefreshedDetail, {
                outcome: outcomeMessage(outcome),
                detail,
              })
            : detail;
        },
      });
      return null;
    } finally {
      if (requestId === this.requestId) {
        this.pendingRequest = null;
      }
    }
  }

  private isCurrent(requestId: number) {
    return this.active && requestId === this.requestId;
  }

  private setState(value: CodexRuntimeRequestState) {
    if (
      this.stateValue.state === value.state &&
      this.stateValue.message === value.message
    ) {
      return;
    }
    this.stateValue = Object.freeze(value);
    this.onStateChange?.(this.snapshot());
  }
}

/**
 * `noUpdate` only says this run installed nothing; Codex's own message says
 * whether it still restarted a runtime older than the installation.
 */
function outcomeMessage(outcome: CodexUpdateOutcome | null) {
  const detail = outcome?.message ?? "";
  if (outcome?.status !== "updated") {
    return detail;
  }
  const headline = outcome.installedVersion
    ? message(copy.updatedVersion, { version: outcome.installedVersion })
    : message(copy.appServerUpdated);
  return detail ? `${headline} ${detail}` : headline;
}
