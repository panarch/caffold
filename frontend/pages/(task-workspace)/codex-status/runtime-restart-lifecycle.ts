import type { CodexStatus } from "#app/api.js";
import { message } from "#app/localization.js";
import type { CodexRuntimeRequestState } from "./model.js";
import { copy } from "./runtime-restart-lifecycle.locale.js";

const IDLE_RESTART_STATE = Object.freeze({
  state: "idle",
  message: "",
});

interface RuntimeRestartOptions {
  onStateChange?: (state: CodexRuntimeRequestState) => void;
  refreshStatus: () => Promise<CodexStatus | null>;
  restartRuntime: () => Promise<unknown>;
}

export class CodexRuntimeRestartLifecycle {
  private readonly onStateChange: RuntimeRestartOptions["onStateChange"];
  private readonly refreshStatus: RuntimeRestartOptions["refreshStatus"];
  private readonly restartRuntime: RuntimeRestartOptions["restartRuntime"];
  private active = false;
  private requestId = 0;
  private pendingRequest: Promise<CodexStatus | null> | null = null;
  private stateValue: CodexRuntimeRequestState = IDLE_RESTART_STATE;

  constructor({
    onStateChange,
    refreshStatus,
    restartRuntime,
  }: RuntimeRestartOptions) {
    this.onStateChange = onStateChange;
    this.refreshStatus = refreshStatus;
    this.restartRuntime = restartRuntime;
  }

  connect() {
    this.active = true;
  }

  disconnect() {
    this.active = false;
    this.requestId += 1;
    this.pendingRequest = null;
    this.setState(IDLE_RESTART_STATE);
  }

  snapshot() {
    return this.stateValue;
  }

  reset() {
    if (!this.pendingRequest) {
      this.setState(IDLE_RESTART_STATE);
    }
  }

  restart(): Promise<CodexStatus | null> {
    if (!this.active) {
      return Promise.resolve(null);
    }
    if (this.pendingRequest) {
      return this.pendingRequest;
    }

    const requestId = ++this.requestId;
    this.setState({ state: "restarting", message: "" });
    const request = this.runRestart(requestId);
    this.pendingRequest = request;
    return request;
  }

  private async runRestart(requestId: number): Promise<CodexStatus | null> {
    let runtimeRestarted = false;
    try {
      await this.restartRuntime();
      runtimeRestarted = true;
      if (!this.isCurrent(requestId)) {
        return null;
      }

      this.setState({ state: "refreshing", message: "" });
      const status = await this.refreshStatus();
      if (!this.isCurrent(requestId)) {
        return null;
      }
      if (status?.readiness?.state === "restartRequired") {
        this.setState({
          state: "failed",
          get message() {
            return message(
              copy.codexStillReportsThatSharedRuntimeMustBeRestarted,
            );
          },
        });
        return status;
      }

      this.setState({
        state: "succeeded",
        get message() {
          return message(copy.codexRuntimeRestarted);
        },
      });
      return status;
    } catch (error) {
      if (!this.isCurrent(requestId)) {
        return null;
      }
      this.setState({
        state: "failed",
        get message() {
          const detail = error instanceof Error ? error.message : String(error);
          return runtimeRestarted
            ? message(
                copy.codexRuntimeRestartedButReadinessCouldNotBeRefreshed,
                {
                  detail,
                },
              )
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
