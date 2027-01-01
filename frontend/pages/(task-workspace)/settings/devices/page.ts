import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import {
  type DeviceHistory,
  deviceHistory,
  issuePairingKey,
  type RegisteredDevice,
  registeredDevices,
  renameDevice,
  revokeDevice,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  KeyboardContexts,
  mergeKeyboardNavigationContexts,
} from "#app/keyboard-navigation.js";
import "#app/keyboard-navigation/components/presentation.js";
import { displayLocale, message } from "#app/localization.js";
import "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import { returnPopoverFocus } from "#app/popover-focus.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import "#components/copy-value.js";
import type { CaffoldCopyValue } from "#components/copy-value.js";
import { inlineIcon } from "#components/icons.js";
import { settingsSectionTitle } from "../sections.js";
import { copy } from "./page.locale.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactButton from "#app/component-styles/compact-icon-button.css.js";
import styles from "./page.css.js";

type HistoryView =
  | { state: "loading"; request: AbortController; page?: DeviceHistory }
  | { state: "ready"; page: DeviceHistory }
  | { state: "failed"; page?: DeviceHistory; before?: number };

type DeviceAction = { kind: "rename" | "revoke"; target: RegisteredDevice };

// Add opens issuing -> issued -> expired or issuing -> failed. A row
// starts ready -> saving -> closed or failed -> saving. Close or leave
// retires the prompt, including any response issued for that instance.
type Prompt =
  | { kind: "add"; state: "issuing" | "failed" | "expired" }
  | { kind: "add"; state: "issued"; key: string; seconds: number }
  | (DeviceAction & { state: "ready" | "saving" | "failed" });

@customElement("caffold-settings-devices-page")
export class CaffoldSettingsDevicesPage extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".button"),
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(compactButton, ".more"),
    styles,
  ];

  @state() private accessor devices: RegisteredDevice[] | null = null;
  @state() private accessor history: HistoryView | null = null;
  @state() private accessor prompt: Prompt | null = null;
  @state() private accessor error = false;

  private reading?: AbortController;
  private timer?: number;
  private refresh?: number;

  private readonly hints = new ActionHints(this);
  private readonly dialogHints = new ActionHints(this);
  private readonly keyboard = new KeyboardContexts(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly scrollport = new DrawnRef<HTMLDivElement>(this);

  private readonly historyDialog = new DrawnRef<CaffoldContentDialog>(this);
  private readonly historyScroll = new ScrollSurfaces(this);
  private readonly log = new DrawnRef<HTMLDivElement>(this);

  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);
  private readonly clipboard = new DrawnRef<CaffoldCopyValue>(this);
  private readonly buttons = new DrawnRefs<HTMLButtonElement>(this);
  private readonly alias = new DrawnRef<HTMLInputElement>(this);
  private readonly add = new DrawnRef<HTMLButtonElement>(this);

  activate() {
    void this.read();

    this.refresh ??= window.setInterval(() => {
      if (document.hidden || this.busy) return;

      if (!this.reading) void this.read();
      if (this.history?.state === "ready" && this.log.value?.scrollTop === 0) {
        void this.readHistory();
      }
    }, 5000);
  }

  deactivate() {
    clearInterval(this.refresh);
    this.refresh = undefined;
    this.reading?.abort();

    this.historyDialog.value?.close(undefined, { focusOpener: false });
    this.clearHistory();

    this.dialog.value?.close(undefined, { focusOpener: false });
    this.clearPrompt();
  }

  override disconnectedCallback() {
    this.deactivate();
    super.disconnectedCallback();
  }

  protected override updated() {
    this.buttons.prune();
  }

  private async read() {
    this.reading?.abort();
    const request = new AbortController();
    this.reading = request;

    try {
      const devices = await registeredDevices(request.signal);
      if (request.signal.aborted) return;

      this.devices = devices;
      this.error = false;
    } catch {
      if (!request.signal.aborted) this.error = true;
    } finally {
      if (this.reading === request) this.reading = undefined;
    }
  }

  actionHintScope(pull: ActionHintPull = {}) {
    return this.hints.scope({
      ...pull,
      scopeId: pull.scopeId ?? "settings:devices",
    });
  }

  scrollSurfaceScope(pull: ScrollSurfacePull = {}) {
    return this.surfaces.scope({
      ...pull,
      scopeId: pull.scopeId ?? "settings:devices",
      label: settingsSectionTitle("devices"),
    });
  }

  keyboardNavigationContexts() {
    return mergeKeyboardNavigationContexts(
      this.keyboard.contexts({
        scopeId: "settings:devices",
        actionHints: (pull) => this.hints.scope(pull),
      }),
      this.historyDialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.dialogHints.scope(pull),
        scroll: (pull) => this.historyScroll.scope(pull),
      }) ?? [],
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) =>
          mergeActionHintScopes(
            this.dialogHints.scope(pull),
            this.clipboard.value?.actionHintScope({
              ...pull,
              scopeId: `${pull.scopeId}:key`,
            }),
          ),
      }) ?? [],
    );
  }

  override render() {
    const add = message(copy.add);
    const history = message(copy.history);

    return html`
      <div
        class="scroll"
        ${drawn(this.scrollport)}
        ${this.surfaces.surface({
          id: "scroll",
          clipRoots: () => [this, this.scrollport.value],
        })}
      >
        <div class="content">
          <header>
            <p>${message(copy.description)}</p>

            <div class="actions">
              <button
                class="button"
                data-emphasis="primary"
                ${drawn(this.add)}
                ${this.hint("add", add)}
                @click=${() => this.ask({ kind: "add" })}
              >
                ${inlineIcon("Plus", "", "icon")}${add}
              </button>
              <button
                class="button"
                aria-haspopup="dialog"
                ${this.hint("history", history)}
                @click=${this.openHistory}
              >
                ${inlineIcon("History", "", "icon")}${history}
              </button>
            </div>
          </header>

          <div class="devices">
            ${this.error ? this.retryList() : nothing}
            ${this.deviceRows()}
          </div>
        </div>
      </div>

      ${this.history ? this.securityHistory(this.history) : nothing}
      ${this.confirmation()}
    `;
  }

  private retryList() {
    const retry = message(copy.retry);

    return html`
      <p role="alert">
        ${message(copy.failed)}
        <button
          class="button"
          ${this.hint("retry", retry)}
          @click=${() => this.read()}
        >
          ${inlineIcon("RefreshCw", "", "icon")}${retry}
        </button>
      </p>
    `;
  }

  private deviceRows() {
    if (!this.devices) {
      return this.error ? nothing : html`<p>${message(copy.loading)}</p>`;
    }

    return repeat(
      this.devices,
      (device) => device.id,
      (device) => this.row(device),
    );
  }

  private row(device: RegisteredDevice) {
    const { id, alias, isCurrent, issuer } = device;
    const info = identify(device);
    const name = alias || info.name;
    const menu = `device-${id}`;
    const label = `${message(copy.actions)} · ${name} ${id}`;

    return html`
      <article>
        ${inlineIcon(info.icon, "", "icon")}
        <h4><bdi>${name}</bdi></h4>
        <p>
          ${alias ? html`<bdi>${info.name}</bdi>` : nothing}
          <code>${id}</code>
          ${isCurrent ? html`<strong>${message(copy.current)}</strong>` : nothing}
        </p>

        <dl>
          <dt>${message(copy.registered)}</dt>
          <dd>${deviceTime(device.registeredAt)}</dd>

          <dt>${message(copy.used)}</dt>
          <dd>${deviceTime(device.lastUsedAt)}</dd>

          <dt>${message(copy.issuer)}</dt>
          <dd>${this.keyIssuer(issuer)}</dd>
        </dl>

        <button
          class="more"
          ${drawn(this.buttons.of(id))}
          ${this.hint(menu, label)}
          popovertarget=${menu}
          title=${label}
          aria-label=${label}
        >
          ${inlineIcon("Ellipsis", "", "icon")}
        </button>

        <div
          id=${menu}
          popover="auto"
          role="group"
          aria-label=${label}
          @beforetoggle=${returnPopoverFocus}
          ${this.keyboard.popover({ id: menu, label, sessionBound: true })}
          @caffold:keyboard-session-dismiss=${(event: Event) => {
            (event.currentTarget as HTMLElement).hidePopover();
          }}
        >
          ${this.menuAction(device, "rename", "Pencil")}
          ${this.menuAction(device, "revoke", "Trash2")}
          <caffold-keyboard-navigation-presentation
            ${this.keyboard.presentation()}
          ></caffold-keyboard-navigation-presentation>
        </div>
      </article>
    `;
  }

  private keyIssuer(issuer: string) {
    if (issuer === "host") return message(copy.host);

    const device = this.devices?.find((d) => d.id === issuer);
    if (!device) return html`<code>${issuer}</code>`;

    return html`<bdi>${deviceName(device)}</bdi> (<code>${issuer}</code>)`;
  }

  private menuAction(
    target: RegisteredDevice,
    kind: DeviceAction["kind"],
    icon: string,
  ) {
    const id = `${kind}:${target.id}`;
    const label = message(copy[kind]);

    return html`
      <button
        ${this.hints.button({
          id,
          label,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          badgeAt: "center-end",
        })}
        @click=${(event: Event) => {
          const button = event.currentTarget as HTMLButtonElement;
          button.parentElement?.hidePopover();
          void this.ask({ kind, target });
        }}
      >
        ${inlineIcon(icon, "", "menu-icon")}
        <span>${label}</span>
      </button>
    `;
  }

  private hint(id: string, label: string) {
    return this.hints.button({
      id,
      label,
      action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
    });
  }

  private openHistory(event: Event) {
    void this.readHistory();
    this.performUpdate();
    this.historyDialog.value?.show({ opener: event.currentTarget as Element });
  }

  private async readHistory(before?: number) {
    if (this.history?.state === "loading") return;

    const page = this.history?.page;
    const request = new AbortController();
    this.history = { state: "loading", request, page };

    try {
      const next = await deviceHistory(request.signal, before);
      if (request.signal.aborted) return;

      if (page && before !== undefined) {
        next.lines = [...page.lines, ...next.lines];
      } else if (page && this.log.value?.scrollTop) {
        // The reader scrolled down while the first page refreshed.
        this.history = { state: "ready", page };
        return;
      }

      this.history = { state: "ready", page: next };
    } catch {
      if (!request.signal.aborted) {
        this.history = { state: "failed", page, before };
      }
    }
  }

  private securityHistory(history: HistoryView) {
    const title = message(copy.history);

    return html`
      <caffold-content-dialog
        ${drawn(this.historyDialog)}
        narrow
        height="fit-content"
        .heading=${title}
        .closeLabel=${message(copy.close)}
        .keyboardId=${"devices:history"}
        @close=${this.clearHistory}
      >
        <div
          class="history"
          role="region"
          aria-label=${title}
          tabindex="0"
          ${drawn(this.log)}
          ${this.historyScroll.surface({
            id: "history",
            label: () => title,
            axes: ["vertical"],
            clipRoots: () => [this.log.value],
          })}
        >
          ${history.page?.lines.map((line) => html`<code dir="ltr">${line}</code>`)}
          ${this.historyFooter(history)}
        </div>
      </caffold-content-dialog>
    `;
  }

  private historyFooter(history: HistoryView) {
    if (!history.page && history.state === "loading") {
      return html`<p role="status">${message(copy.loading)}</p>`;
    }

    const retry = history.state === "failed";
    const before = retry ? history.before : history.page?.before;
    if (!retry && before == null) return nothing;

    const label = message(retry ? copy.retry : copy.older);
    const loading = history.state === "loading";

    return html`
      ${retry ? html`<p role="alert">${message(copy.failed)}</p>` : nothing}
      <button
        class="button"
        ?disabled=${loading}
        ${this.dialogHints.button({
          id: retry ? "history-retry" : "older",
          label,
          when: !loading,
          action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          clipRoots: () => [this.log.value],
        })}
        @click=${() => this.readHistory(before ?? undefined)}
      >
        ${inlineIcon(retry ? "RefreshCw" : "ChevronDown", "", "icon")}${label}
      </button>
    `;
  }

  private clearHistory() {
    if (this.history?.state === "loading") this.history.request.abort();
    this.history = null;
  }

  private get busy() {
    return this.prompt?.state === "issuing" || this.prompt?.state === "saving";
  }

  private async ask(action: DeviceAction | { kind: "add" }) {
    if (this.prompt) return;

    const prompt: Prompt =
      action.kind === "add"
        ? { kind: "add", state: "issuing" }
        : { ...action, state: "ready" };
    this.prompt = prompt;

    await this.updateComplete;
    if (this.prompt !== prompt) return;

    this.dialog.value?.show({
      opener:
        prompt.kind === "add"
          ? this.add.value
          : this.buttons.get(prompt.target.id),
    });

    if (prompt.kind !== "add") return;

    try {
      const issued = await issuePairingKey();
      if (this.prompt !== prompt) return;

      const expires = Date.now() + (issued.expiresAt - issued.now) * 1000;

      const tick = () => {
        const seconds = Math.ceil((expires - Date.now()) / 1000);

        if (seconds <= 0) {
          clearInterval(this.timer);
          this.prompt = { kind: "add", state: "expired" };
        } else {
          this.prompt = {
            kind: "add",
            state: "issued",
            key: issued.key,
            seconds,
          };
        }
      };

      this.timer = window.setInterval(tick, 1000);
      tick();
    } catch {
      if (this.prompt === prompt) {
        this.prompt = { kind: "add", state: "failed" };
      }
    }
  }

  private clearPrompt() {
    clearInterval(this.timer);
    this.prompt = null;
  }

  private confirmation() {
    const prompt = this.prompt;
    if (!prompt) return nothing;

    const add = prompt.kind === "add";
    const editing = prompt.kind === "rename";
    const target = add ? null : prompt.target;
    const cancel = message(add ? copy.close : copy.cancel);

    return html`
      <caffold-form-dialog
        ${drawn(this.dialog)}
        .heading=${message(copy[prompt.kind])}
        .keyboardId=${`devices:${prompt.kind}`}
        .busy=${this.busy && !add}
        ?divided=${editing}
        ?danger=${prompt.kind === "revoke"}
        @close=${this.clearPrompt}
        @cancel=${(event: Event) => {
          if (this.busy && !add) event.preventDefault();
        }}
      >
        ${target ? this.deviceDescription(target) : nothing}
        ${this.promptContent(prompt)}
        ${prompt.state === "failed" ? html`<p role="alert">${message(copy.failed)}</p>` : nothing}

        <button
          slot="actions"
          class="button"
          value="cancel"
          ?disabled=${this.busy && !add}
          ${this.dialogHints.button({
            id: "cancel",
            label: cancel,
            action: ACTION_HINT_ACTION.DIALOG_BUTTON,
          })}
        >
          ${inlineIcon("X", "", "icon")}${cancel}
        </button>
        ${add ? nothing : this.confirmButton(prompt.kind)}
      </caffold-form-dialog>
    `;
  }

  private deviceDescription(target: RegisteredDevice) {
    return html`
      <p slot="description">
        <bdi>${deviceName(target)}</bdi> · ${target.id}
        ${target.isCurrent ? message(copy.current) : nothing}
      </p>
    `;
  }

  private promptContent(prompt: Prompt) {
    if (prompt.kind === "add") return this.keyContent(prompt);

    if (prompt.kind === "revoke") {
      const warning = prompt.target.isCurrent ? copy.self : copy.warning;
      return html`<p>${message(warning)}</p>`;
    }

    const label = message(copy.alias);

    return html`
      <form
        id="alias"
        @submit=${(event: Event) => {
          event.preventDefault();
          void this.submit();
        }}
      >
        <label class="field">
          ${label}
          <input
            ${drawn(this.alias)}
            autofocus
            maxlength="80"
            .value=${prompt.target.alias}
            ?disabled=${this.busy}
            ${this.dialogHints.textbox({
              id: "alias",
              label,
              action: ACTION_HINT_ACTION.DIALOG_TEXTBOX_FOCUS,
            })}
          >
        </label>
      </form>
    `;
  }

  private keyContent(prompt: Extract<Prompt, { kind: "add" }>) {
    if (prompt.state === "issuing") {
      return html`<p>${message(copy.loading)}</p>`;
    }
    if (prompt.state === "expired") {
      return html`<p>${message(copy.expired)}</p>`;
    }
    if (prompt.state !== "issued") return nothing;

    const minutes = String(Math.floor(prompt.seconds / 60)).padStart(2, "0");
    const seconds = String(prompt.seconds % 60).padStart(2, "0");

    return html`
      <div class="key">
        <code dir="ltr">${prompt.key}</code>
        <caffold-copy-value
          ${drawn(this.clipboard)}
          .value=${prompt.key}
          .label=${message(copy.pairingKey)}
        ></caffold-copy-value>
      </div>
      <p>${message(copy.remaining)} <bdi>${minutes}:${seconds}</bdi></p>
    `;
  }

  private confirmButton(kind: DeviceAction["kind"]) {
    const label = message(kind === "rename" ? copy.save : copy.revoke);

    return html`
      <button
        slot="actions"
        class="button"
        data-emphasis=${kind === "rename" ? "primary" : "danger"}
        ?disabled=${this.busy}
        @click=${this.submit}
        ${this.dialogHints.button({
          id: "confirm",
          label,
          action: ACTION_HINT_ACTION.DIALOG_BUTTON,
        })}
      >
        ${inlineIcon(kind === "rename" ? "Save" : "Trash2", "", "icon")}${label}
      </button>
    `;
  }

  private async submit() {
    const prompt = this.prompt;
    if (!prompt || prompt.kind === "add" || prompt.state === "saving") return;

    const { target, kind } = prompt;
    const saving: Prompt = { kind, target, state: "saving" };
    this.prompt = saving;

    try {
      if (kind === "rename") {
        await renameDevice(target.id, this.alias.value?.value ?? "");
      } else {
        await revokeDevice(target.id);
      }

      if (kind === "revoke" && target.isCurrent) {
        location.reload();
        return;
      }

      if (this.prompt !== saving) return;

      this.dialog.value?.close(undefined, { focusOpener: kind === "rename" });
      if (kind === "revoke") this.add.value?.focus();
      await this.read();
    } catch {
      if (this.prompt === saving) {
        this.prompt = { kind, target, state: "failed" };
      }
    }
  }
}

function deviceTime(seconds: number) {
  const date = new Date(seconds * 1000);
  return html`<time datetime=${date.toISOString()}>${date.toLocaleString(displayLocale())}</time>`;
}

function deviceName(device: RegisteredDevice) {
  return device.alias || identify(device).name;
}

function identify({ browser: ua, ipad }: RegisteredDevice) {
  if (ua.startsWith("Caffold Server/"))
    return { name: "Caffold Server · macOS", icon: "Monitor" };

  let browser = "";
  if (/Edg/.test(ua)) browser = "Edge";
  else if (/Chrome|CriOS/.test(ua)) browser = "Chrome";
  else if (/Firefox|FxiOS/.test(ua)) browser = "Firefox";
  else if (/Safari/.test(ua)) browser = "Safari";

  let platform = "";
  if (ipad || /iPad/.test(ua)) platform = "iPadOS";
  else if (/iPhone|iPod/.test(ua)) platform = "iOS";
  else if (/Android/.test(ua)) platform = "Android";
  else if (/Mac OS/.test(ua)) platform = "macOS";
  else if (/Windows/.test(ua)) platform = "Windows";
  else if (/Linux/.test(ua)) platform = "Linux";

  let icon = platform ? "Monitor" : "MonitorSmartphone";
  if (
    platform === "iPadOS" ||
    /Tablet/.test(ua) ||
    (platform === "Android" && !/Mobile/.test(ua))
  ) {
    icon = "Tablet";
  } else if (/iPhone|Mobile/.test(ua)) {
    icon = "Smartphone";
  }

  const name = [browser, platform].filter(Boolean).join(" · ");
  return { name: name || message(copy.browser), icon };
}
