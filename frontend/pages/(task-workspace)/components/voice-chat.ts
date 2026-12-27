import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { requestJson } from "#app/api/request.js";
import { getWorkspaces, type Workspace } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import { isolateText, message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/loading-text.js";
import "#components/select.js";
import "#components/form-dialog.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import "./(conversation)/content-dialog.js";
import type { CaffoldContentDialog } from "./(conversation)/content-dialog.js";
import "./voice-level-meter.js";
import type { CaffoldVoiceLevelMeter } from "./voice-level-meter.js";
import "./voice-chat/components/dial.js";
import type {
  LiveSubscription,
  WorkspaceLiveUpdates,
} from "../live-updates.js";
import { CallAudio } from "../voice-chat/audio.js";
import {
  type Active,
  type Call,
  type Choice,
  callDetail,
  configure,
  type Detail,
  dateLabel,
  elapsed,
  label,
  resultLabel,
  serviceFailure,
  settings,
  showVoiceEntry,
  type Update,
} from "../voice-chat/model.js";
import type { CallDial } from "./voice-chat/components/dial.js";
import { copy } from "./voice-chat.locale.js";

import iconStyle from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactStyle from "#app/component-styles/compact-icon-button.css.js";
import styles from "./voice-chat.css.js";

@customElement("caffold-voice-chat")
export class CaffoldVoiceChat extends CaffoldElement {
  static override styles = [
    scopedStyle(buttonStyle, ".button"),
    scopedStyle(compactStyle, ".tool"),
    scopedStyle(iconStyle, ".icon"),
    styles,
  ];

  @property({ attribute: false }) accessor groups: Workspace[] = [];
  @state() private accessor active: Active | null = null;
  @state() private accessor detail: Detail | null = null;
  @state() private accessor failure: Call | null = null;
  @state() private accessor dialId = "";
  @state() private accessor notice = "";
  @state() private accessor deleting = false;
  @state() private accessor changingDevice: CallAudio | null = null;

  private readonly meter = new DrawnRef<CaffoldVoiceLevelMeter>(this);
  private readonly mic = new DrawnRef<HTMLButtonElement>(this);
  private readonly dial = new DrawnRef<CallDial>(this);
  private readonly dialog = new DrawnRef<CaffoldContentDialog>(this);
  private readonly confirm = new DrawnRef<CaffoldFormDialog>(this);
  private readonly alert = new DrawnRef<CaffoldFormDialog>(this);
  private readonly port = new DrawnRef<HTMLElement>(this);
  private readonly inlineVideo = new DrawnRef<HTMLElement>(this);
  private readonly transcript = new DrawnRef<HTMLElement>(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly hints = new ActionHints(this);
  private readonly barHints = new ActionHints(this);

  private live: WorkspaceLiveUpdates | null = null;
  private binding: LiveSubscription | null = null;
  private timer = 0;
  private request = 0;
  private settingsRequest = 0;
  private historyRequest = 0;
  private audio: CallAudio | null = null;

  private get owned() {
    return this.active && this.active.callId === this.audio?.callId;
  }

  private bot(id: string) {
    return this.groups.flatMap((g) => g.bots).find((b) => b.botId === id);
  }

  duringDictation(until: AbortSignal) {
    this.audio?.duringDictation(until);
  }

  connect(live: WorkspaceLiveUpdates) {
    this.live = live;
    this.subscribe();
    void this.readSettings();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.settingsRequest++;
    this.historyRequest++;
    this.request++;
    this.binding?.close();
    window.clearInterval(this.timer);
    this.timer = 0;
    this.audio?.close();
    this.audio = null;
  }

  private async readSettings() {
    const request = ++this.settingsRequest;
    try {
      const config = await settings();
      if (request === this.settingsRequest) showVoiceEntry(config.visible);
    } catch {
      /* Opening a dialer checks the current settings again. */
    }
  }

  private subscribe() {
    this.binding?.close();
    this.binding =
      this.live?.subscribeVoiceChat(this.detail?.call.callId ?? "", {
        onEvent: (_, payload) => this.receive(payload as Update),
        onError: (_, options) => {
          if (options?.closed) this.binding?.retry();
        },
      }) ?? null;
  }

  private receive(update: Update) {
    const detail = this.detail;

    switch (update.type) {
      case "settings":
        void this.readSettings();
        return;
      case "history":
        this.historyChanged();
        return;
      case "line":
        if (!detail || detail.call.callId !== update.callId) return;
        this.preserve(() => {
          detail.lines[update.line.index] = update.line;
          this.requestUpdate();
        }, true);
        return;
      case "state":
        this.syncCall(update.active, update.result === "failed");
        if (
          update.result === "canceled" &&
          detail?.call.callId === update.ended
        ) {
          this.dialog.value?.close();
        }
        return;
      case "snapshot":
        this.syncCall(update.active, true);
        if (detail && detail.call.callId === update.callId && update.lines) {
          const lines = update.lines;
          this.preserve(() => {
            this.detail = { ...detail, lines };
          }, true);
        }
        // Reconcile a hangup or a deletion missed while the stream was down.
        this.historyChanged();
        void this.readSettings();
    }
  }

  private syncCall(active: Active | null, checkFailure: boolean) {
    const previous = this.active;
    this.active = active;

    if (active && active.callId !== previous?.callId) {
      this.failure = null;
      if (!this.bot(active.botId)) void this.loadCaller(active);
    }

    if (active && !this.timer) {
      this.timer = window.setInterval(() => this.requestUpdate(), 1000);
    } else if (!active) {
      window.clearInterval(this.timer);
      this.timer = 0;
    }

    const id = this.audio?.callId;
    if (!id) return;
    if (id === active?.callId) {
      if (active.status !== "live") this.meter.value?.reset();
      this.audio?.sync(active);
      return;
    }

    this.audio?.close();
    this.audio = null;
    if (!active && checkFailure && this.detail?.call.callId !== id) {
      void this.showFailure(id);
    }
  }

  private async loadCaller(call: Active) {
    const previous = this.groups;
    try {
      const groups = await getWorkspaces();
      if (this.active?.callId === call.callId && this.groups === previous) {
        this.groups = groups;
      }
    } catch {
      // Keep the call controls available while the Bot list is unavailable.
    }
  }

  private async showFailure(id: string) {
    const request = this.request;
    try {
      const { call } = await callDetail(id);
      if (
        request === this.request &&
        !this.active &&
        call.result === "failed"
      ) {
        this.failure = call;
      }
    } catch {
      // A deleted record has no failure to display.
    }
  }

  private historyChanged() {
    this.dispatchEvent(new Event("caffold:history-changed"));
    const id = this.detail?.call.callId;
    if (!id || this.deleting || this.active?.callId === id) return;
    const request = ++this.historyRequest;
    void callDetail(id)
      .then((data) => {
        if (request === this.historyRequest && this.detail?.call.callId === id)
          this.preserve(() => {
            this.detail = data;
          }, false);
      })
      .catch((error) => {
        if (
          request === this.historyRequest &&
          error.status === 404 &&
          this.detail?.call.callId === id
        )
          this.dialog.value?.close();
      });
  }

  private preserve(change: () => void, follow: boolean) {
    const port = this.port.value;
    const body = this.transcript.value;
    const bottom =
      port && port.scrollHeight - port.clientHeight - port.scrollTop < 3;
    const y = body?.offsetTop;
    const top = port?.scrollTop;
    change();
    this.performUpdate();
    if (!port) return;
    if (bottom && follow) port.scrollTop = port.scrollHeight;
    else if (body && y !== undefined && top !== undefined && body.isConnected)
      port.scrollTop = top + body.offsetTop - y;
  }

  readonly intent = ({
    detail: { kind, id, opener },
  }: HTMLElementEventMap["caffold:voice-request"]) => {
    if (kind === "dial") void this.openDial(id, opener);
    else void this.openDetail(id, opener);
  };

  private inform(text: string) {
    this.notice = text;
    this.performUpdate();
    this.alert.value?.show();
  }

  private async openDial(id: string, opener: HTMLElement | null) {
    const request = ++this.request;
    try {
      const config = await settings();
      const services = config.providers.filter((p) => p.configured);
      if (request !== this.request) return;
      if (!services.length) {
        configure(this);
        return;
      }
      const last = await requestJson<Choice>(
        `/api/bots/${encodeURIComponent(id)}/last-voice`,
      );
      if (request !== this.request) return;
      this.dialId = id;
      this.performUpdate();
      this.dial.value?.show(services, config.previewHashes, last, opener);
    } catch {
      if (request === this.request) this.inform(message(copy.error));
    }
  }

  private readonly start = async (choice: Choice, rate: number) => {
    let audio: CallAudio;
    try {
      audio = await CallAudio.prepare(
        rate,
        (voice, mic) => {
          this.meter.value?.setLevel(voice);
          this.mic.value?.style.setProperty(
            "--input-level",
            `${Math.round(mic * 100)}%`,
          );
        },
        () => this.requestUpdate(),
      );
    } catch {
      return message(copy.micError);
    }
    try {
      const { active, owner } = await requestJson<{
        active: Active;
        owner: string;
      }>(
        "/api/calls",
        {},
        { method: "POST", body: { botId: this.dialId, choice } },
      );
      this.audio = audio;
      this.failure = null;
      audio.attach(active, owner);
      this.syncCall(active, false);
      void this.openDetail(active.callId);
      return "";
    } catch {
      audio.close();
      return message(copy.failed);
    }
  };

  private async openDetail(id: string, opener?: HTMLElement | null) {
    const request = ++this.request;
    try {
      const detail = await callDetail(id);
      if (request !== this.request) return;
      this.failure = null;
      this.detail = detail;
      this.performUpdate();
      this.dialog.value?.show({ opener });
      this.subscribe();
      const port = this.port.value;
      if (port) port.scrollTop = detail.call.result ? 0 : port.scrollHeight;
    } catch (error) {
      if (this.request === request)
        this.inform(
          message(
            (error as { status: number }).status === 404
              ? copy.missing
              : copy.error,
          ),
        );
    }
  }

  private closeDetail() {
    // A new dial request can start before the previous dialog's close event arrives.
    this.historyRequest++;
    this.detail = null;
    this.subscribe();
  }

  private async deleteRecord() {
    const id = this.detail?.call.callId;
    if (!id || this.deleting) return;
    this.deleting = true;
    try {
      await requestJson(`/api/calls/${id}`, {}, { method: "DELETE" });
      this.confirm.value?.close();
      this.dialog.value?.close();
      this.dispatchEvent(new Event("caffold:history-changed"));
    } catch {
      this.inform(message(copy.error));
    } finally {
      this.deleting = false;
    }
  }

  private async end(id: string) {
    try {
      await requestJson(`/api/calls/${id}/end`, {}, { method: "POST" });
    } catch {
      this.inform(message(copy.error));
    }
  }

  actionHintScope() {
    return this.barHints.scope({ scopeId: "voice-bar", clipRoots: [this] });
  }

  keyboardNavigationContexts() {
    return mergeKeyboardNavigationContexts(
      this.dial.value?.keyboardNavigationContexts() ?? [],
      this.dialog.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
        scroll: (pull) => this.surfaces.scope(pull),
      }) ?? [],
      this.confirm.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
      }) ?? [],
      this.alert.value?.keyboardNavigationContexts({
        actionHints: (pull) => this.hints.scope(pull),
      }) ?? [],
    );
  }

  private hint(id: string, label: string, bar = false) {
    return (bar ? this.barHints : this.hints).button({
      id,
      label,
      action: bar
        ? ACTION_HINT_ACTION.BUTTON_ACTIVATE
        : ACTION_HINT_ACTION.DIALOG_BUTTON,
    });
  }

  override render() {
    return html`
      ${this.bar()}
      <caffold-call-dial
        ${drawn(this.dial)}
        .bot=${this.bot(this.dialId) ?? null}
        .inCall=${!!this.active}
        .start=${this.start}
      ></caffold-call-dial>
      ${this.detailView()}
      <caffold-form-dialog
        danger
        ${drawn(this.confirm)}
        .keyboardId=${"delete-call"}
        .busy=${this.deleting}
        .heading=${message(copy.deleteTitle)}
      >
        <p slot="description">${message(copy.deleteBody)}</p>
        <button
          class="button"
          slot="actions"
          value="cancel"
          autofocus
          ${this.hint("cancel", message(copy.cancel))}
        >
          ${inlineIcon("X", "", "icon")}${message(copy.cancel)}
        </button>
        <button
          class="button"
          slot="actions"
          data-emphasis="danger"
          ?disabled=${this.deleting}
          ${this.hint("delete", message(copy.delete))}
          @click=${this.deleteRecord}
        >
          ${inlineIcon("Trash2", "", "icon")}${message(copy.delete)}
        </button>
      </caffold-form-dialog>
      <caffold-form-dialog ${drawn(this.alert)} .keyboardId=${"call-alert"} .heading=${this.notice}>
        <button class="button" slot="actions" value="ok" ${this.hint("ok", message(copy.ok))}>
          ${inlineIcon("Check", "", "icon")}${message(copy.ok)}
        </button>
      </caffold-form-dialog>
    `;
  }

  private bar() {
    const call = this.active ?? this.failure;
    if (!call) return nothing;

    const name = this.bot(call.botId)?.title || message(copy.title);
    const state = this.active?.status ?? "failed";
    const withMeter = this.owned && state !== "connecting";

    return html`
      <div class="bar" data-state=${state}>
        <button
          class="info"
          ${this.hint("open", name, true)}
          @click=${(e: Event) => this.openDetail(call.callId, e.currentTarget as HTMLElement)}
        >
          <bdi class="name">${name}</bdi>
          ${
            this.active
              ? this.status(this.active)
              : html`<span class="status">${message(call.connectedAt ? copy.disconnected : copy.failed)}</span>`
          }
          ${
            withMeter
              ? html`<caffold-voice-level-meter compact ${drawn(this.meter)}></caffold-voice-level-meter>`
              : nothing
          }
        </button>
        ${this.active ? this.controls(this.active, true) : this.dismissFailure()}
      </div>
    `;
  }

  private status(call: Active) {
    const text = message(this.owned ? copy[call.status] : copy.elsewhere);
    return html`
      <span class="status">
        ${
          this.owned && call.connectedAt
            ? this.stableLabel(text, [
                message(copy.live),
                message(copy.paused),
                message(copy.reconnecting),
              ])
            : text
        }
        ${
          call.connectedAt
            ? html`<span class="elapsed"> · <bdi dir="ltr">${elapsed(Date.now() - call.connectedAt)}</bdi></span>`
            : nothing
        }
      </span>
    `;
  }

  // Stack the alternatives in one grid cell so changing the current label
  // neither shifts the next control nor changes the accessible name.
  private stableLabel(text: string, choices: string[]) {
    return html`<span class="label">
      ${choices.map(
        (choice) =>
          html`<span aria-hidden=${choice === text ? nothing : "true"}>${choice}</span>`,
      )}
    </span>`;
  }

  private dismissFailure() {
    const close = message(copy.close);
    return html`
      <button
        class="tool"
        ${this.hint("close", close, true)}
        aria-label=${close}
        @click=${() => {
          this.failure = null;
        }}
      >
        ${inlineIcon("X", "", "icon")}
      </button>
    `;
  }

  private detailView() {
    const row = this.detail?.call;
    const name = row ? this.bot(row.botId)?.title || message(copy.title) : "";
    const current = this.active?.callId === row?.callId ? this.active : null;
    const status = current ? this.status(current) : this.historyStatus(row);
    const progress =
      current?.progress === "connecting"
        ? "serviceConnecting"
        : current?.progress;

    return html`
      <caffold-content-dialog
        ${drawn(this.dialog)}
        .narrow=${true}
        height="medium"
        .heading=${message(copy.title)}
        .closeLabel=${message(copy.close)}
        .keyboardId=${"voice-detail"}
        @close=${this.closeDetail}
      >
        <div class="viewer">
          <div class="call-info">
            <div>
              <bdi class="name" title=${name}>${name}</bdi>
              ${current?.status === "connecting" && this.owned ? nothing : status}
            </div>
            ${row?.result ? this.deleteButton() : this.deviceSelect(current)}
            ${current && current.status !== "connecting" && this.owned ? this.pictureButton() : nothing}
          </div>
          <span class="inline-video" aria-hidden="true" inert ${drawn(this.inlineVideo)}></span>
          <div
            class="scroll"
            ${drawn(this.port)}
            ${this.surfaces.surface({
              id: "transcript",
              label: () => name,
              clipRoots: () => [this.port.value],
            })}
          >
            ${row?.result ? this.metadata(row) : nothing}
            <div class="lines" ${drawn(this.transcript)}>
              ${this.detail?.lines.map(
                (line) =>
                  html`<p dir="auto" class=${line.speaker}>${line.text}</p>`,
              )}
            </div>
            ${
              progress
                ? html`<div class="waiting"><caffold-loading-text>${message(copy[progress])}</caffold-loading-text></div>`
                : nothing
            }
          </div>
          ${current ? html`<footer>${this.controls(current)}</footer>` : nothing}
        </div>
      </caffold-content-dialog>
    `;
  }

  private historyStatus(row?: Call) {
    if (!row) return "";
    return [dateLabel(row.createdAt, true), resultLabel(row, true)]
      .filter(Boolean)
      .join(" · ");
  }

  protected override updated() {
    const current = this.active;
    const inDetail =
      current &&
      this.owned &&
      current.callId === this.detail?.call.callId &&
      current.status !== "connecting";
    this.audio?.picture?.syncInline(
      inDetail ? this.inlineVideo.value : undefined,
      this.drawPicture,
    );
  }

  private pictureButton() {
    const picture = this.audio?.picture;
    if (!picture?.available) return nothing;

    const label = message(copy.picture);
    return html`
      <button
        class="button"
        ${this.hint("picture", label)}
        title=${label}
        aria-label=${label}
        aria-pressed=${picture.showing}
        ?disabled=${picture.opening}
        @click=${async () => {
          if (picture.showing) return picture.close();
          try {
            await picture.open(this.drawPicture);
          } catch {
            if (this.audio?.picture === picture)
              this.inform(message(copy.pictureError));
          }
        }}
      >
        ${inlineIcon("PictureInPicture2", "", "icon")}${message(copy.pictureLabel)}
      </button>
    `;
  }

  private readonly drawPicture = (frame: CanvasRenderingContext2D) => {
    const call = this.active;
    const mic = this.mic.value;
    const meter = this.meter.value;
    if (!call || !mic || !meter) return;

    const style = getComputedStyle(this);
    const token = (name: string) => style.getPropertyValue(name).trim();
    const rtl = style.direction === "rtl";
    const scale = Number(token("--interface-scale"));
    const name = this.bot(call.botId)?.title || message(copy.title);
    const clock = call.connectedAt
      ? elapsed(Date.now() - call.connectedAt)
      : "";

    // Each line has its own center so a long name cannot move the signals.
    frame.fillStyle = token(
      call.status === "live"
        ? "--success-soft"
        : call.status === "paused"
          ? "--surface-muted"
          : "--warning-chip-bg",
    );
    frame.fillRect(0, 0, 320, 180);
    frame.textAlign = "center";
    frame.textBaseline = "middle";
    frame.direction = rtl ? "rtl" : "ltr";
    frame.fillStyle = style.color;
    frame.font = `600 ${13 * scale}px ${style.fontFamily}`;
    frame.fillText(isolateText(pictureTitle(frame, name, 280)), 160, 58);
    frame.font = `${11 * scale}px ${style.fontFamily}`;
    frame.fillStyle = token("--control-fg");
    frame.fillText(
      `${message(copy[call.status])} · \u2066${clock}\u2069`,
      160,
      83,
      280,
    );

    frame.fillStyle = getComputedStyle(meter).color;
    for (const [i, level] of meter.readings.entries()) {
      const height = 3 + 18 * level;
      frame.globalAlpha = 0.2 + 0.8 * level;
      frame.beginPath();
      frame.roundRect(
        rtl ? 205 - i * 7 : 112 + i * 7,
        121 - height / 2,
        3,
        height,
        1.5,
      );
      frame.fill();
    }
    frame.globalAlpha = 1;
    frame.fillStyle = token("--border-strong");
    frame.fillRect(rtl ? 145 : 174, 107, 1, 28);
    frame.save();
    frame.translate(rtl ? 108 : 184, 107);
    frame.scale(28 / 24, 28 / 24);
    frame.strokeStyle = getComputedStyle(mic).color;
    frame.lineWidth = 2;
    frame.lineCap = "round";
    frame.lineJoin = "round";
    frame.stroke(new Path2D(call.muted ? mutedIcon : micIcon));
    frame.restore();
  };

  private deviceSelect(current: Active | null) {
    const audio = this.audio;
    if (
      !current ||
      current.status === "connecting" ||
      !this.owned ||
      !audio ||
      audio.devices.length < 2
    )
      return nothing;

    const label = message(copy.device);
    const id = audio.deviceId;
    const selected = audio.devices.find((device) => device.deviceId === id);
    return html`
      <caffold-select class="device">
        <select
          ${this.hints.select({
            id: "device",
            label,
            action: ACTION_HINT_ACTION.CONTROL_SELECT_OPEN,
          })}
          aria-label=${label}
          title=${selected?.label ?? label}
          ?disabled=${this.changingDevice === audio || current.status === "reconnecting"}
          @change=${this.changeDevice}
        >
          ${selected ? nothing : html`<option value="" disabled selected>${label}</option>`}
          ${audio.devices.map(
            (device) => html`
              <option .selected=${device === selected} value=${device.deviceId}>
                ${device.label}
              </option>
            `,
          )}
        </select>
      </caffold-select>
    `;
  }

  private async changeDevice(event: Event) {
    const audio = this.audio;
    if (!audio) return;
    const select = event.currentTarget as HTMLSelectElement;
    const id = select.value;
    select.value = audio.deviceId ?? "";
    this.changingDevice = audio;
    try {
      await audio.changeDevice(id);
    } catch {
      if (this.audio === audio) this.inform(message(copy.deviceError));
    } finally {
      if (this.changingDevice === audio) this.changingDevice = null;
    }
  }

  private deleteButton() {
    const remove = message(copy.delete);
    return html`
      <button
        class="button"
        ${this.hint("remove", remove)}
        @click=${(e: Event) => this.confirm.value?.show({ opener: e.currentTarget as HTMLElement })}
      >
        ${inlineIcon("Trash2", "", "icon")}${remove}
      </button>
    `;
  }

  private metadata(row: Call) {
    return html`
      <div class="meta">
        <bdi dir="ltr">${label(row.voiceProvider)} · ${row.voiceModel} · ${row.voiceName}</bdi>
        ${row.reason ? html`<p role="alert" dir="auto">${this.reason(row.reason)}</p>` : nothing}
        ${row.summary ? html`<p dir="auto">${row.summary}</p>` : nothing}
      </div>
    `;
  }

  private reason(text: string) {
    const known = [
      copy.preparationFailed,
      copy.missingContext,
      copy.serviceInterrupted,
      copy.callerDisconnected,
    ].find((reason) => reason.en === text);
    return known ? message(known) : (serviceFailure(text) ?? text);
  }

  private controls(call: Active, bar = false) {
    const cancel = call.status === "connecting";
    const stop = message(cancel ? copy.cancelDial : copy.end);
    return html`
      <div class="controls">
        ${this.owned && !cancel ? this.audioControls(call, bar) : nothing}
        <button
          class=${bar ? "tool end" : "button"}
          data-emphasis="danger"
          ${this.hint("end", stop, bar)}
          aria-label=${stop}
          title=${stop}
          @click=${() => this.end(call.callId)}
        >
          ${inlineIcon("PhoneOff", "", "icon")}${bar ? nothing : stop}
        </button>
      </div>
    `;
  }

  private audioControls(call: Active, bar: boolean) {
    const locked = call.status === "reconnecting";
    const mute = message(call.muted ? copy.unmute : copy.mute);
    const pause = message(call.paused ? copy.resume : copy.paused);
    return html`
      <button
        class=${bar ? "tool mic" : "button"}
        ${bar ? drawn(this.mic) : nothing}
        ${this.hint("mute", mute, bar)}
        title=${mute}
        aria-label=${mute}
        aria-pressed=${call.muted}
        ?disabled=${locked}
        @click=${() => this.audio?.control({ mute: !call.muted })}
      >
        ${inlineIcon(call.muted ? "MicOff" : "Mic", "", "icon")}
        ${
          bar
            ? nothing
            : this.stableLabel(
                message(call.muted ? copy.unmuteLabel : copy.muteLabel),
                [message(copy.muteLabel), message(copy.unmuteLabel)],
              )
        }
      </button>
      <button
        class=${bar ? "tool" : "button"}
        ${this.hint("pause", pause, bar)}
        title=${pause}
        aria-label=${pause}
        ?disabled=${locked}
        @click=${() => this.audio?.control({ pause: !call.paused })}
      >
        ${inlineIcon(call.paused ? "Play" : "Pause", "", "icon")}
        ${bar ? nothing : this.stableLabel(pause, [message(copy.paused), message(copy.resume)])}
      </button>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-voice-chat": CaffoldVoiceChat;
  }
}

let titleSegments: Intl.Segmenter;

function pictureTitle(
  frame: CanvasRenderingContext2D,
  name: string,
  width: number,
) {
  if (frame.measureText(name).width <= width) return name;

  titleSegments ??= new Intl.Segmenter();
  let prefix = "";
  for (const { segment } of titleSegments.segment(name)) {
    if (frame.measureText(`${prefix}${segment}…`).width > width) break;
    prefix += segment;
  }
  return `${prefix.trimEnd()}…`;
}

// The call bar's Mic and MicOff outlines in the same 24-unit icon box.
const micIcon =
  "M12 19v3 M19 10v2a7 7 0 0 1-14 0v-2 M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0Z";
const mutedIcon =
  "M3 3l18 18 M12 19v3 M5 10v2a7 7 0 0 0 10 6 M9 9v3a3 3 0 0 0 5 2 M15 9V5a3 3 0 0 0-6-1";
