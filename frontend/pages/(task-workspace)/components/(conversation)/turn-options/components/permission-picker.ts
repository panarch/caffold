import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { KeyboardContexts } from "#app/keyboard-navigation.js";
import { message as translate } from "#app/localization.js";
import { copy } from "./permission-picker.locale.js";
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

/** The approval menu confirms a dangerous choice and keeps focus on the option after cancellation. */
@customElement("caffold-permission-picker")
export class CaffoldPermissionPicker extends CaffoldElement {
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
  // Undefined while loading, null when a settled catalog has no selection.
  private shownPermission: PermissionOption | null | undefined;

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

  setSnapshot(state: PermissionPickerSnapshot) {
    this.state = state;
    // Keep the last label until the next model's list settles or the loading delay passes.
    if (state.list) {
      this.shownPermission = state.selected;
    } else if (!state.hasModel || state.showLoading) {
      this.shownPermission = undefined;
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
          label: translate(copy.chooseApprovalMode),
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
        aria-label=${translate(copy.chooseApprovalMode)}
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
          label: translate(copy.permissionOptions),
          sessionBound: true,
        })}
        style=${`--task-menu-anchor: --${this.popoverId}`}
        id=${this.popoverId}
        data-placement=${this.state.placement}
        class="task-permission-popover"
        popover="auto"
        role="menu"
        aria-label=${translate(copy.approvalModes)}
        @beforetoggle=${this.handleBeforeToggle}
        @caffold:keyboard-session-dismiss=${this.closeMenu}
        @click=${this.handleClick}
      >
        <div class="task-permission-popover-content">
          <p class="task-permission-heading">${translate(copy.permissions)}</p>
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
      pending: shown === undefined,
      deferred: shown === undefined && !showLoading,
      title: fixed
        ? translate(PERMISSION_FIXED_WHEN_CONVERSATION_STARTS)
        : locked
          ? lockedReason ||
            translate(copy.approvalModeCanBeChangedAfterActiveTurnFinishes)
          : !settled
            ? translate(copy.loadingPermissionModes)
            : settled.error
              ? translate(copy.permissionModesCouldNotBeLoadedError, {
                  error: settled.error,
                })
              : selected
                ? permissionText(selected).label
                : translate(copy.noApprovalModeAvailableHere),
      label: shown
        ? (COMPACT_PERMISSION_MODE_LABELS[shown.mode] ??
          permissionText(shown).label)
        : shown === null
          ? translate(copy.unavailable)
          : "",
      dangerous: Boolean(shown?.dangerous),
      unavailable: shown === null,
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
      !window.confirm(translate(permissionText(option).confirmation))
    ) {
      this.restorePermissionOptionFocus(control, option.mode);
      return;
    }
    this.closeMenu();
    this.dispatchEvent(
      new CustomEvent<string>("caffold:permission-picker-select", {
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
  const text = permissionText(option);
  const description = option.allowed
    ? text.description
    : `${text.description} ${text.reason}`;
  return html`<button
    ${hints.button({
      id: `permission:${encodeURIComponent(option.mode)}`,
      label: optionLabel(`${text.label} ${description}`, selected),
      action: ACTION_HINT_ACTION.PERMISSION_SELECT,
      badgeAt: "center-end",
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
      <strong>${text.label}</strong>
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
        >${translate(copy.loadingPermissionModes2)}</caffold-loading-text
      ></p>`;
  }
  if (list.error) {
    const message = translate(
      copy.permissionModesCouldNotBeLoadedErrorReloadPage,
      { error: list.error },
    );
    return html`<p class="task-permission-note">${message}</p>`;
  }
  if (!list.options.length) {
    return html`<p class="task-permission-note"
      >${translate(copy.noApprovalModeAvailableHere)}</p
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
  get askForApproval() {
    return translate(copy.askApproval);
  },
  get approveForMe() {
    return translate(copy.autoReview);
  },
  get fullAccess() {
    return translate(copy.fullAccess);
  },
};

// Copy for the catalog kind that a conversation-create choice cannot change.
// Grok is the agent that currently reports it.
const PERMISSION_FIXED_WHEN_CONVERSATION_STARTS =
  copy.grokFixesPermissionModeWhenConversationStartsStartNew;

// Localize the fixed catalog entries our drivers present. A newly installed
// agent can supply its own labels, descriptions, and diagnostics.
const driverModes = [
  {
    mode: "askForApproval",
    label: copy.askForApproval,
    description: copy.askForApprovalDescription,
    reason: copy.profileUnavailable,
  },
  {
    mode: "approveForMe",
    label: copy.approveForMe,
    description: copy.approveForMeDescription,
    reason: copy.profileUnavailable,
  },
  {
    mode: "fullAccess",
    label: copy.fullAccess,
    description: copy.fullAccessDescription,
    reason: copy.profileUnavailable,
  },
  {
    mode: "auto",
    label: copy.automatic,
    description: copy.automaticDescription,
    reason: copy.modelUnavailable,
  },
  {
    mode: "default",
    label: copy.askEachTime,
    description: copy.askEachTimeDescription,
  },
  {
    mode: "acceptEdits",
    label: copy.acceptEdits,
    description: copy.acceptEditsDescription,
  },
  { mode: "plan", label: copy.planOnly, description: copy.planOnlyDescription },
  {
    mode: "bypassPermissions",
    label: copy.fullAccess,
    description: copy.claudeFullAccessDescription,
  },
  { mode: "ask", label: copy.askFirst, description: copy.askFirstDescription },
  {
    mode: "autoMode",
    label: copy.grokDecides,
    description: copy.grokDecidesDescription,
  },
  {
    mode: "yoloMode",
    label: copy.grokAllowAll,
    description: copy.grokAllowAllDescription,
  },
  {
    mode: "manual",
    label: copy.manual,
    description: copy.manualDescription,
    reason: copy.copilotPolicy,
  },
  {
    mode: "assisted",
    label: copy.assisted,
    description: copy.assistedDescription,
    reason: copy.copilotPolicy,
  },
  {
    mode: "allow-all",
    label: copy.grokAllowAll,
    description: copy.copilotAllowAllDescription,
    reason: copy.copilotPolicy,
  },
  {
    mode: "bypassPermissions",
    label: copy.bypassPermissions,
    description: copy.bypassPermissionsDescription,
  },
  {
    mode: "auto",
    label: copy.grokAllowAll,
    description: copy.gooseAllowAllDescription,
    confirmation: copy.gooseAllowAllConfirmation,
  },
  {
    mode: "approve",
    label: copy.askEachTime,
    description: copy.gooseAskEachTimeDescription,
  },
  {
    mode: "smart_approve",
    label: copy.smartApproval,
    description: copy.smartApprovalDescription,
  },
  {
    mode: "goose-default",
    label: copy.gooseDefault,
    description: copy.gooseDefaultDescription,
  },
];

function permissionText(option: PermissionOption) {
  let { label, description, unavailableReason: reason } = option;
  let confirmation =
    copy.fullAccessRemovesSandboxRestrictionsAndApprovalPromptsFor;
  if (option.mode === "caffold:decides") {
    label = translate(copy.caffoldDecides);
    // The host embeds the selected reviewer's name in this version of its API.
    const [before, after] = copy.reviewedDescription.en.split("{reviewer}");
    if (description.startsWith(before) && description.endsWith(after)) {
      const reviewer = description.slice(before.length, -after.length);
      description = translate(copy.reviewedDescription, { reviewer });
    }
    // Older hosts send the previous Settings page name in this reason.
    if (
      reason === copy.needsApprovalKey.en ||
      reason === "Add a key in Settings → Decision Model."
    )
      reason = translate(copy.needsApprovalKey);
  } else {
    const known = driverModes.find(
      (entry) => entry.mode === option.mode && entry.label.en === label,
    );
    if (known) {
      label = translate(known.label);
      if (known.confirmation) confirmation = known.confirmation;
      if (description === known.description.en)
        description = translate(known.description);
      if (known.reason && reason === known.reason.en)
        reason = translate(known.reason);
    }
  }
  return {
    label: label || option.mode,
    description,
    confirmation,
    reason: reason || translate(copy.notAvailableHere),
  };
}

declare global {
  interface HTMLElementEventMap {
    "caffold:permission-picker-select": CustomEvent<string>;
  }

  interface HTMLElementTagNameMap {
    "caffold-permission-picker": CaffoldPermissionPicker;
  }
}
