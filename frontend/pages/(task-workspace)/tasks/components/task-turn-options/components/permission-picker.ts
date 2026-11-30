import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon, warmIcons } from "#components/icons.js";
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

import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import loadingRing from "../component-styles/loading-ring.css.js";
import optionCheck from "../component-styles/option-check.css.js";
import pickerButton from "../component-styles/picker-button.css.js";
import pickerOption from "../component-styles/picker-option.css.js";
import pickerPopover from "../component-styles/picker-popover.css.js";
import styles from "./permission-picker.css.js";

export interface PermissionOption {
  mode: string;
  label: string;
  description: string;
  allowed: boolean;
  unavailableReason: string;
  dangerous: boolean;
}

export interface PermissionPickerSnapshot {
  hasModel: boolean;
  list: { options: PermissionOption[]; error: string } | null;
  selected: PermissionOption | null;
  showLoading: boolean;
  locked: boolean;
  lockedReason: string;
  fixed: boolean;
  placement: "above" | "below";
}

// What the closed approval control shows once a list describes it.
interface PermissionFace {
  label: string;
  dangerous: boolean;
  unavailable: boolean;
}

/** The approval menu confirms a dangerous choice and keeps focus on the option after cancellation. */
@customElement("caffold-task-permission-picker")
export class CaffoldTaskPermissionPicker extends CaffoldElement {
  static override styles = [
    scopedStyle(pickerButton, ".task-permission-button"),
    scopedStyle(pickerPopover, ".task-permission-popover"),
    scopedStyle(pickerOption, ".task-permission-option"),
    scopedStyle(optionCheck, ".task-option-check"),
    scopedStyle(loadingRing, ".task-picker-spinner"),
    scopedStyle(busySpin, ".task-picker-spinner"),
    styles,
  ];

  private state!: PermissionPickerSnapshot;
  private readonly popoverId = pickerPopoverId("permission");
  private readonly button = new DrawnRef<HTMLButtonElement>(this);
  private readonly menu = new DrawnRef<HTMLElement>(this);
  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly iconsReady = () => this.requestUpdate();
  private shownPermission: PermissionFace | null = null;

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("caffold:icons-ready", this.iconsReady);
    void warmIcons();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.closeMenu();
    window.removeEventListener("caffold:icons-ready", this.iconsReady);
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

  setSnapshot(state: PermissionPickerSnapshot) {
    this.state = state;
    // Keep the last label until the next model's list settles or the loading delay passes.
    if (state.list) {
      const permission = state.selected;
      this.shownPermission = {
        label: permission
          ? compactPermissionModeLabel(permission.mode, permission.label)
          : "Unavailable",
        dangerous: Boolean(permission?.dangerous),
        unavailable: !permission,
      };
    } else if (!state.hasModel || state.showLoading) {
      this.shownPermission = null;
    }
    this.requestUpdate();
    this.performUpdate();
    if (state.fixed || state.locked) this.closeMenu();
  }

  override render() {
    if (!this.state) return nothing;
    const permission = this.control();
    return html`
      <button
        ${drawn(this.button)}
        ${this.hints.button({
          id: "permission",
          label: "Choose approval mode",
          action: ACTION_HINT_ACTION.PERMISSION_OPEN,
        })}
        type="button"
        class=${buttonClasses("task-permission-button", {
          "is-dangerous": permission.dangerous,
          "is-unavailable": permission.unavailable,
          "is-deferred": permission.deferred,
        })}
        style=${`anchor-name: --${this.popoverId}`}
        popovertarget=${this.popoverId}
        popovertargetaction="toggle"
        aria-label="Choose approval mode"
        title=${permission.title}
        aria-busy=${permission.busy ? "true" : nothing}
        ?disabled=${permission.disabled}
      >${
        permission.pending
          ? LOADING_SLOT
          : html`${inlineIcon(
              "Shield",
              "",
              "task-permission-icon",
            )}<span class="task-permission-label"
              >${permission.label}</span
            >`
      }</button>
      <div
        ${drawn(this.menu)}
        ${this.keyboard.popover({
          id: "permission-options",
          label: "Permission options",
          sessionBound: true,
        })}
        style=${`--task-menu-anchor: --${this.popoverId}`}
        id=${this.popoverId}
        data-placement=${this.state.placement}
        class="task-permission-popover"
        popover="auto"
        role="menu"
        aria-label="Approval modes"
        @beforetoggle=${this.handleBeforeToggle}
        @caffold:keyboard-session-dismiss=${this.closeMenu}
        @click=${this.handleClick}
      >
        <div class="task-permission-popover-content">
          <p class="task-permission-heading">Permissions</p>
          ${permissionBody(this.state.list, this.state.selected, this.hints)}
        </div>
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </div>
    `;
  }

  private control() {
    const {
      list: settled,
      fixed,
      locked,
      selected,
      showLoading,
      lockedReason,
    } = this.state;
    const shown = this.shownPermission;
    return {
      disabled: fixed || locked,
      busy: !settled,
      pending: !shown,
      deferred: !shown && !showLoading,
      title: fixed
        ? PERMISSION_FIXED_WHEN_CONVERSATION_STARTS
        : locked
          ? lockedReason ||
            "Approval mode can be changed after the active turn finishes."
          : !settled
            ? "Loading permission modes"
            : settled.error
              ? `Permission modes could not be loaded. ${settled.error}`
              : (selected?.label ?? "No approval mode is available here."),
      label: shown?.label ?? "",
      dangerous: Boolean(shown?.dangerous),
      unavailable: Boolean(shown?.unavailable),
    };
  }

  private handleBeforeToggle(event: ToggleEvent) {
    const popover = this.menu.value;
    if (event.target !== popover || !popover) return;
    if (event.newState === "open") {
      if (this.state.locked || this.state.fixed) {
        event.preventDefault();
        return;
      }
      constrainPickerPopover(popover, this.button.value, this.state.placement);
    }
    returnPopoverFocus(event);
  }

  private handleClick(event: Event) {
    const control =
      event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>("[data-permission-mode]")
        : null;
    if (!control || this.state.locked || this.state.fixed) return;
    const permissionMode = control.dataset.permissionMode;
    const option = this.state.list?.options.find(
      (item) => item.mode === permissionMode,
    );
    if (!option?.allowed) return;
    if (
      option.dangerous &&
      this.state.selected?.mode !== option.mode &&
      !window.confirm(
        "Full access removes sandbox restrictions and approval prompts for subsequent turns. Continue?",
      )
    ) {
      this.restorePermissionOptionFocus(control, option.mode);
      return;
    }
    this.closeMenu();
    this.dispatchEvent(
      new CustomEvent<string>("caffold:task-permission-picker-select", {
        detail: option.mode,
      }),
    );
  }

  private restorePermissionOptionFocus(
    control: HTMLButtonElement,
    permissionMode: string,
  ) {
    const popover = this.menu.value;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (
          !this.isConnected ||
          !popover ||
          this.menu.value !== popover ||
          !popover.matches(":popover-open") ||
          !popover.contains(control) ||
          control.dataset.turnOptionsAction !== "select-permission" ||
          control.dataset.permissionMode !== permissionMode ||
          control.disabled
        ) {
          return;
        }
        control.focus({ preventScroll: true });
      });
    });
  }
}

function permissionOption(
  option: PermissionOption,
  selectedMode: string,
  hints: ActionHints,
) {
  const selected = option.mode === selectedMode;
  // Why a mode is withheld is the agent's to say; the interface only shows it.
  const unavailable = option.allowed ? "" : ` ${option.unavailableReason}`;
  const description = `${option.description}${unavailable}`;
  return html`<button
    ${hints.button({
      id: `permission:${encodeURIComponent(option.mode)}`,
      label: optionLabel(`${option.label} ${description}`, selected),
      action: ACTION_HINT_ACTION.PERMISSION_SELECT,
      badgeAt: "center-right",
    })}
    type="button"
    class=${`task-permission-option${option.dangerous ? " is-dangerous" : ""}`}
    data-turn-options-action="select-permission"
    data-permission-mode=${option.mode}
    aria-pressed=${selected ? "true" : "false"}
    ?autofocus=${selected}
    ?disabled=${!option.allowed}
  >
    <span>
      <strong>${option.label}</strong>
      <small>${description}</small>
    </span>
    ${selected ? selectedCheck() : nothing}
  </button>`;
}

function permissionBody(
  list: PermissionPickerSnapshot["list"],
  selected: PermissionOption | null,
  hints: ActionHints,
) {
  if (!list) {
    return html`<p class="task-permission-note"><caffold-loading-text
        >Loading permission modes...</caffold-loading-text
      ></p>`;
  }
  if (list.error) {
    const message = `Permission modes could not be loaded. ${list.error} Reload the page to try again.`;
    return html`<p class="task-permission-note">${message}</p>`;
  }
  if (!list.options.length) {
    return html`<p class="task-permission-note"
      >No approval mode is available here.</p
    >`;
  }
  return repeat(
    list.options,
    (option) => option.mode,
    (option) => permissionOption(option, selected?.mode ?? "", hints),
  );
}

// A mode is named by the agent that offers it, and the agent sends a label
// with it. These are the shorter forms the compact control needs. A mode this
// does not recognize is a mode an agent added, and it keeps the agent's own
// label without Caffold shipping a line for it.
const COMPACT_PERMISSION_MODE_LABELS: Record<string, string> = {
  askForApproval: "Ask approval",
  approveForMe: "Auto review",
  fullAccess: "Full access",
};

// Copy for the catalog kind that a conversation-create choice cannot change.
// Grok is the agent that currently reports it.
const PERMISSION_FIXED_WHEN_CONVERSATION_STARTS =
  "Grok fixes the permission mode when the conversation starts; start a new Task to change it.";

function compactPermissionModeLabel(mode: string, label: string) {
  return COMPACT_PERMISSION_MODE_LABELS[mode] ?? (label || mode);
}

declare global {
  interface HTMLElementEventMap {
    "caffold:task-permission-picker-select": CustomEvent<string>;
  }

  interface HTMLElementTagNameMap {
    "caffold-task-permission-picker": CaffoldTaskPermissionPicker;
  }
}
