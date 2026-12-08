import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import type { RunnerStatus } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message as translate } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
import { copy } from "./runtime.locale.js";
import "./runtime/components/runtime-restart-dialog.js";
import type { CaffoldSettingsRuntimeRestartDialog } from "./runtime/components/runtime-restart-dialog.js";
import "./alert.js";
import "./detail-list.js";
import type { SettingsDetailRow } from "./detail-list.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./runtime.css.js";

@customElement("caffold-settings-runtime")
export class CaffoldSettingsRuntime extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".settings-button"),
    scopedStyle(actionIcon, ".settings-button-icon"),
    styles,
  ];
  @property() accessor agentName = "Claude";
  @property() accessor description = "";
  @property({ attribute: false }) accessor rows: SettingsDetailRow[] = [];
  @property({ type: Boolean }) accessor disabled = false;
  @property({ type: Boolean }) accessor restarting = false;
  @property() accessor message = "";
  @property({ type: Boolean }) accessor failed = false;
  private readonly hints = new ActionHints(this);
  private readonly dialog = new DrawnRef<CaffoldSettingsRuntimeRestartDialog>(
    this,
  );

  private readonly iconsReady = () => this.requestUpdate();

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override render() {
    return html`
      <div class="settings-runtime-control">
        <div><h3>${translate(copy.runtime)}</h3><p data-runtime-summary>${this.description}</p></div>
        <button
          ${this.hints.button({ id: "restart-runtime", label: translate(copy.restartRuntime), action: ACTION_HINT_ACTION.BUTTON_ACTIVATE })}
          type="button" class="settings-button" data-emphasis ?disabled=${this.disabled || this.restarting}
          @click=${() => this.dialog.value?.open()}
        >${inlineIcon("RotateCw", "", "settings-button-icon")}${this.restarting ? translate(copy.restarting) : translate(copy.restartRuntime)}</button>
      </div>
      <caffold-settings-detail-list .rows=${this.rows}></caffold-settings-detail-list>
      ${
        this.failed
          ? html`<caffold-settings-alert class="settings-runtime-message" ?hidden=${!this.message}>${this.message}</caffold-settings-alert>`
          : html`<p class="settings-runtime-message" role="status" ?hidden=${!this.message}>${this.message}</p>`
      }
      <caffold-settings-runtime-restart-dialog ${drawn(this.dialog)} .agentName=${this.agentName}
        @caffold:runtime-restart-confirmed=${(event: Event) => {
          if (this.disabled || this.restarting) event.stopPropagation();
        }}
      ></caffold-settings-runtime-restart-dialog>`;
  }
  close() {
    this.dialog.value?.close();
  }
  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
    this.close();
  }
  keyboardNavigationContexts() {
    return this.dialog.value?.keyboardNavigationContexts() ?? [];
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }
}

export function runnerStatusRows(runtime?: RunnerStatus): SettingsDetailRow[] {
  if (!runtime) return [{ key: "runner", label: translate(copy.runner) }];
  if (runtime.running === null)
    return [
      {
        key: "runner",
        label: translate(copy.runner),
        value: translate(copy.unavailableValue1, {
          value1: runtime.error ? ` — ${runtime.error}` : "",
        }),
        state: "negative",
      },
    ];
  if (!runtime.running)
    return [
      {
        key: "runner",
        label: translate(copy.runner),
        value: translate(copy.notRunning),
      },
    ];
  return [
    {
      key: "runner",
      label: translate(copy.runner),
      value: translate(copy.runningPidPid, { pid: runtime.pid }),
    },
    {
      key: "sessions",
      label: translate(copy.sessions),
      value: String(runtime.sessions),
    },
    {
      key: "runner-build",
      label: translate(copy.runnerBuild),
      value: runtime.version,
      kind: "code",
    },
    ...(runtime.idleTimeoutSecs !== null
      ? [
          {
            key: "idle-timeout",
            label: translate(copy.idleTimeout),
            value:
              runtime.idleTimeoutSecs < 60
                ? translate(copy.seconds, { seconds: runtime.idleTimeoutSecs })
                : translate(copy.minutesMin, {
                    minutes: Math.round(runtime.idleTimeoutSecs / 60),
                  }),
          },
        ]
      : []),
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-settings-runtime": CaffoldSettingsRuntime;
  }
}
