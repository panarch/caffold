import { html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  KeyboardContexts,
  mergeKeyboardNavigationContexts,
} from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { directionalValue, message } from "#app/localization.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import { copy } from "./provider-list.locale.js";
import "./provider-list/components/key-dialog.js";
import type { CaffoldSettingsKeyDialog } from "./provider-list/components/key-dialog.js";
import "./provider-list/components/key-removal-dialog.js";
import type { CaffoldSettingsKeyRemovalDialog } from "./provider-list/components/key-removal-dialog.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import styles from "./provider-list.css.js";

export type { SettingsKeySaveDetail } from "./provider-list/components/key-dialog.js";
export type { SettingsKeyRemoveDetail } from "./provider-list/components/key-removal-dialog.js";

export interface SettingsProviderRow {
  id: string;
  name: string;
  // The model it uses, or the company it sends to.
  detail?: string;
  // What choosing it does. Left out where there is nothing to choose.
  chooseLabel?: string;
  // The API key it needs, for the list to add, replace, and remove.
  key?: SettingsProviderKey;
  // Where it needs something else, what the page says about that. Left out,
  // with the button, until the settings have been read.
  setup?: SettingsProviderSetup;
}

export interface SettingsProviderKey {
  // Left out until the settings have been read.
  saved?: boolean;
  // What to know before typing one, a paragraph each.
  notes: readonly string[];
  // What stops working when the chosen provider loses it.
  removalNote?: string;
}

export interface SettingsProviderSetup {
  status: string;
  // It is chosen and cannot be used yet, so its status stands out.
  needed?: boolean;
  // What its button does.
  action: string;
  icon: string;
}

export const SETTINGS_PROVIDER_CHOOSE_EVENT =
  "caffold:settings-provider-choose";
export const SETTINGS_PROVIDER_ACTION_EVENT =
  "caffold:settings-provider-action";
export const SETTINGS_KEY_CLOSE_EVENT = "caffold:settings-key-close";

export interface SettingsProviderChooseDetail {
  provider: string;
}

export interface SettingsProviderActionDetail {
  provider: string;
  opener: HTMLElement;
}

// Whose key a dialog is open for, and whether it asks to remove that key.
interface ManagedKey {
  provider: string;
  removing: boolean;
}

const UNKNOWN_STATUS = "—";

/**
 * The providers a Settings page offers, one row each: the radio that chooses
 * it, its name over its model and status, and one button. For a provider with
 * an API key the button, its menu, and the dialogs they open are the list's;
 * any other button is the page's to answer. The list draws every row because
 * radios group only inside one shadow root.
 *
 * The page owns the settings. It sends what the list asks for, tells it through
 * `busy` and `keyFailure` how a key change is going, and closes the key dialog
 * once the change is made. It locks the list while the settings cannot change,
 * and the draw that locks it puts the radio back on `chosen`.
 */
@customElement("caffold-settings-provider-list")
export class CaffoldSettingsProviderList extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".action"),
    scopedStyle(actionIcon, ".action-icon"),
    styles,
  ];

  @property({ attribute: false })
  accessor rows: readonly SettingsProviderRow[] = [];
  @property({ attribute: false })
  accessor chosen = "";
  @property({ attribute: false })
  accessor locked = false;
  // A change is on its way, and an open key dialog waits for it.
  @property({ attribute: false })
  accessor busy = false;
  // Why the last key change did not do all it was asked.
  @property({ attribute: false })
  accessor keyFailure = "";

  @state() private accessor managed: ManagedKey | null = null;

  private readonly hints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly choices = new DrawnRefs<HTMLLabelElement>(this);
  private readonly buttons = new DrawnRefs<HTMLButtonElement>(this);
  private readonly keyDialog = new DrawnRef<CaffoldSettingsKeyDialog>(this);
  private readonly removalDialog =
    new DrawnRef<CaffoldSettingsKeyRemovalDialog>(this);

  override render() {
    return html`
      <div class="rows">
        ${repeat(
          this.rows,
          (row) => row.id,
          (row) => this.row(row),
        )}
      </div>
      ${this.managed ? this.managedKeyDialog(this.managed) : nothing}
    `;
  }

  // The key to save, which stays out of the event that asks for it.
  get typedKey() {
    return this.keyDialog.value?.key ?? "";
  }

  closeKeyDialog({ focusOpener = true } = {}) {
    this.keyDialog.value?.close({ focusOpener });
    this.removalDialog.value?.close({ focusOpener });
  }

  // Empties the key dialog's field for another key.
  clearTypedKey() {
    this.keyDialog.value?.clear();
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope(pull);
  }

  keyboardNavigationContexts() {
    return mergeKeyboardNavigationContexts(
      this.keyboard.contexts({
        actionHints: (pull) => this.hints.scope(pull),
      }),
      this.keyDialog.value?.keyboardNavigationContexts(),
      this.removalDialog.value?.keyboardNavigationContexts(),
    );
  }

  private row(row: SettingsProviderRow) {
    const { id, name, detail, chooseLabel } = row;
    const setup = this.setup(row);
    const text = html`
      <span class="copy">
        <strong>${name}</strong>
        <span>
          ${detail ? html`<bdi>${detail}</bdi> ·` : nothing}
          <span class="status" ?data-needs-setup=${setup?.needed}>${setup?.status ?? UNKNOWN_STATUS}</span>
        </span>
      </span>
    `;

    return html`
      <div class=${chooseLabel ? "row choosable" : "row"} data-provider=${id}>
        ${chooseLabel ? this.choice(id, chooseLabel, text) : text}
        ${setup ? this.button(row, setup) : nothing}
      </div>
    `;
  }

  // What a row's status and button say: about its key, or what the page gave.
  private setup(row: SettingsProviderRow): SettingsProviderSetup | undefined {
    const { id, key } = row;
    if (!key) return row.setup;
    if (key.saved === undefined) return undefined;

    if (key.saved) {
      return {
        status: message(copy.keySaved),
        action: message(copy.manageKey),
        icon: "KeyRound",
      };
    }

    const needed = this.chosen === id;
    return {
      status: message(needed ? copy.addKeyToUse : copy.noKey),
      needed,
      action: message(copy.addKey),
      icon: "KeyRound",
    };
  }

  private choice(id: string, label: string, text: TemplateResult) {
    return html`
      <label class="choice" ${drawn(this.choices.of(id))}>
        <input
          ${this.hints.radio({
            id: `provider:${id}`,
            label,
            action: ACTION_HINT_ACTION.CONTROL_RADIO_SELECT,
            when: this.chosen !== id,
            anchor: () => this.choices.get(id),
          })}
          type="radio"
          name="provider"
          value=${id}
          .checked=${live(this.chosen === id)}
          ?disabled=${this.rowsLocked}
          @change=${this.choose}
        >
        ${text}
      </label>
    `;
  }

  private button(
    row: SettingsProviderRow,
    { action, icon }: SettingsProviderSetup,
  ) {
    const { id, name, key } = row;
    const label = message(copy.nameAction, {
      name: directionalValue(name),
      action,
    });
    const menu = `settings-provider-${id}`;

    return html`
      <button
        ${drawn(this.buttons.of(id))}
        ${this.hints.button({
          id: `action:${id}`,
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        })}
        type="button"
        class="action"
        popovertarget=${key?.saved ? menu : nothing}
        aria-label=${label}
        title=${label}
        ?disabled=${this.rowsLocked}
        @click=${() => this.press(row)}
      >
        ${inlineIcon(icon, "", "action-icon")}
        <span class="action-label">${action}</span>
      </button>
      ${key?.saved ? this.keyMenu(menu, id, label) : nothing}
    `;
  }

  // A key dialog gives the focus back to its row's button as it closes, so the
  // rows stay unlocked under it.
  private get rowsLocked() {
    return this.locked && !this.managed;
  }

  private keyMenu(id: string, provider: string, label: string) {
    return html`
      <div
        id=${id}
        popover
        role="group"
        aria-label=${label}
        @beforetoggle=${returnPopoverFocus}
        ${this.keyboard.popover({ id, label, sessionBound: true })}
        @caffold:keyboard-session-dismiss=${(event: Event) => {
          (event.currentTarget as HTMLElement).hidePopover();
        }}
      >
        ${this.keyMenuItem(provider, "replace", "Pencil")}
        ${this.keyMenuItem(provider, "remove", "Trash2")}
        <caffold-keyboard-navigation-presentation
          ${this.keyboard.presentation()}
        ></caffold-keyboard-navigation-presentation>
      </div>
    `;
  }

  private keyMenuItem(
    provider: string,
    kind: "replace" | "remove",
    icon: string,
  ) {
    const label = message(copy[kind]);

    return html`
      <button
        ${this.hints.button({
          id: `${kind}:${provider}`,
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          badgeAt: "center-end",
        })}
        type="button"
        @click=${(event: Event) => {
          (event.currentTarget as HTMLElement).parentElement?.hidePopover();
          this.manageKey(provider, { removing: kind === "remove" });
        }}
      >
        ${inlineIcon(icon, "", "menu-icon")}
        <span>${label}</span>
      </button>
    `;
  }

  private managedKeyDialog(managed: ManagedKey) {
    const row = this.rows.find(({ id }) => id === managed.provider);
    if (!row?.key) return nothing;

    const { id, name, key } = row;
    if (managed.removing) {
      return html`
        <caffold-settings-key-removal-dialog
          ${drawn(this.removalDialog)}
          .provider=${id}
          .name=${name}
          .note=${this.chosen === id ? key.removalNote : undefined}
          .busy=${this.busy}
          .failure=${this.keyFailure}
          @close=${() => this.leaveKey(managed)}
        ></caffold-settings-key-removal-dialog>
      `;
    }

    return html`
      <caffold-settings-key-dialog
        ${drawn(this.keyDialog)}
        .provider=${id}
        .name=${name}
        .saved=${Boolean(key.saved)}
        .notes=${key.notes}
        .busy=${this.busy}
        .failure=${this.keyFailure}
        @close=${() => this.leaveKey(managed)}
      ></caffold-settings-key-dialog>
    `;
  }

  private choose(event: Event) {
    const { value } = event.currentTarget as HTMLInputElement;
    this.dispatchEvent(
      new CustomEvent<SettingsProviderChooseDetail>(
        SETTINGS_PROVIDER_CHOOSE_EVENT,
        { detail: { provider: value } },
      ),
    );
  }

  private press({ id, key }: SettingsProviderRow) {
    // The button of a saved key opens its menu by itself.
    if (key?.saved) return;

    if (key) {
      this.manageKey(id);
      return;
    }

    const opener = this.buttons.get(id);
    if (!opener) return;
    this.dispatchEvent(
      new CustomEvent<SettingsProviderActionDetail>(
        SETTINGS_PROVIDER_ACTION_EVENT,
        { detail: { provider: id, opener } },
      ),
    );
  }

  private manageKey(provider: string, { removing = false } = {}) {
    this.managed = { provider, removing };
    this.performUpdate();

    const opener = this.buttons.get(provider);
    this.keyDialog.value?.show({ opener });
    this.removalDialog.value?.show({ opener });
  }

  // A close event comes a frame late, when another dialog may already be open.
  private leaveKey(left: ManagedKey) {
    if (this.managed !== left) return;

    this.managed = null;
    this.dispatchEvent(new Event(SETTINGS_KEY_CLOSE_EVENT));
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:settings-provider-choose": CustomEvent<SettingsProviderChooseDetail>;
    "caffold:settings-provider-action": CustomEvent<SettingsProviderActionDetail>;
  }

  interface HTMLElementTagNameMap {
    "caffold-settings-provider-list": CaffoldSettingsProviderList;
  }
}
