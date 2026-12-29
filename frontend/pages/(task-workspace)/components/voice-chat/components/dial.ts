import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { deviceFetch } from "#app/device-session.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import "#components/loading-text.js";
import { ACTION_HINT_ACTION, ActionHints } from "#app/action-hints.js";
import { requestJson } from "#app/api/request.js";
import { responseError } from "#app/api/response-error.js";
import type { ActiveBot } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { displayLocale, message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import "#components/form-dialog.js";
import "#components/select.js";
import { isTaskActivelyWorking } from "#app/pages/(task-workspace)/runtime-state.js";
import {
  Playback,
  useAudioSession,
} from "#app/pages/(task-workspace)/voice-chat/audio.js";
import {
  type Choice,
  label,
  prioritize,
  type Service,
  serviceFailure,
  type Voice,
  voiceInfo,
} from "#app/pages/(task-workspace)/voice-chat/model.js";
import type { CaffoldFormDialog } from "#components/form-dialog.js";
import { copy } from "./dial.locale.js";

import iconStyle from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./dial.css.js";

type Sample = { chunks: ArrayBuffer[]; complete: boolean };

@customElement("caffold-call-dial")
export class CallDial extends CaffoldElement {
  static override styles = [
    scopedStyle(busySpin, ".spinner"),
    scopedStyle(buttonStyle, ".button"),
    scopedStyle(iconStyle, ".icon"),
    styles,
  ];

  @property({ attribute: false }) accessor bot: ActiveBot | null = null;
  @property({ attribute: false }) accessor inCall = false;
  @property({ attribute: false }) accessor start:
    | ((choice: Choice, rate: number) => Promise<string>)
    | null = null;

  @state() private accessor services: Service[] = [];
  @state() private accessor model = "";
  @state() private accessor voices: Voice[] = [];
  @state() private accessor selected = "";
  @state() private accessor language = "";
  @state() private accessor error = "";
  @state() private accessor busy = false;
  @state() private accessor previewing: {
    voice: string;
    sample: Sample;
  } | null = null;
  @state() private accessor failed: { voice: string; reason: string } | null =
    null;

  private lookup = 0;
  private playback: Playback | null = null;
  private readonly samples = new Map<string, Sample>();
  private previewHashes: Record<string, string> = {};
  private restoreSession?: () => void;
  private readonly dialog = new DrawnRef<CaffoldFormDialog>(this);
  private readonly list = new DrawnRef<HTMLDivElement>(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly hints = new ActionHints(this);

  private get service() {
    return this.services.find((p) => p.models.includes(this.model));
  }

  private get languages() {
    return this.service?.languages ?? [];
  }

  private get voice() {
    return this.voices.find((v) => v.id === this.selected);
  }

  show(
    services: Service[],
    previewHashes: Record<string, string>,
    last: Choice,
    opener: HTMLElement | null,
  ) {
    this.previewHashes = previewHashes;
    this.services = services;
    const provider =
      services.find((p) => p.provider === last.provider) ?? services[0];
    const model = provider.models.includes(last.model)
      ? last.model
      : provider.models[0];
    const voice = last.provider === provider.provider ? last.voice : "";

    this.busy = false;
    this.dialog.value?.show({ opener });
    void this.choose(model, voice);
  }

  private async choose(model: string, previous = "") {
    this.stopPreview();
    this.model = model;
    this.voices = [];
    if (this.list.value) this.list.value.scrollTop = 0;
    this.selected = "";
    this.error = "";

    const locale = displayLocale().split("-")[0];
    this.language = this.languages.includes(locale)
      ? locale
      : this.languages.includes("en")
        ? "en"
        : this.languages[0];

    const service = this.service;
    if (!service) return;

    const request = ++this.lookup;
    try {
      const voices = await requestJson<Voice[]>(
        `/api/voice-chat/voices/${service.provider}`,
      );
      if (this.lookup !== request) return;

      this.voices = voices;
      this.selected =
        voices.find((v) => v.id === previous)?.id ??
        voices.find((v) => v.id === service.defaultVoice)?.id ??
        voices[0]?.id ??
        "";
      if (!this.selected) this.error = message(copy.error);
    } catch {
      if (request === this.lookup) this.error = message(copy.error);
    }
  }

  // No selection → loading → playing → idle. Only this selection can
  // enqueue audio. Superseded downloads can still populate the cache.
  private async preview(voice: string) {
    if (this.previewing?.voice === voice) {
      if (this.previewing.sample.chunks.length) this.stopPreview();
      return;
    }
    this.stopPreview();
    const service = this.service;
    if (!service) return;

    const payload = JSON.stringify({
      choice: { provider: service.provider, model: this.model, voice },
      language: this.language,
    });
    const key = this.previewHashes[this.language] + payload;
    const cached = this.samples.get(key);
    const sample = cached ?? { chunks: [], complete: false };
    this.previewing = { voice, sample };

    try {
      this.restoreSession = useAudioSession("playback");
      this.playback ??= new Playback();
      void this.playback.context.resume();
      if (cached) {
        for (const chunk of cached.chunks) this.playback.play(chunk);
        if (cached.complete) this.finishPreview();
        return;
      }

      this.samples.set(key, sample);
      const response = await deviceFetch("/api/voice-chat/preview", {
        method: "POST",
        headers: { "x-caffold": "1", "content-type": "application/json" },
        body: payload,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw responseError(body, response.status);
      }

      for await (const chunk of sampleChunks(response)) {
        sample.chunks.push(chunk);
        if (sample !== this.previewing?.sample) continue;

        this.playback.play(chunk);
        if (sample.chunks.length === 1) this.requestUpdate();
      }
      if (!sample.chunks.length) throw new Error();
      sample.complete = true;
      if (sample === this.previewing?.sample) this.finishPreview();
    } catch (error) {
      this.samples.delete(key);
      if (sample !== this.previewing?.sample) return;
      this.stopPreview();
      this.failed = {
        voice,
        reason: error instanceof Error ? error.message : "",
      };
    }
  }

  private finishPreview() {
    this.playback?.whenIdle(() => this.stopPreview());
  }

  private stopPreview() {
    this.previewing = null;
    this.failed = null;
    this.playback?.stop();
    this.restoreSession?.();
    this.restoreSession = undefined;
  }

  private dismiss() {
    this.lookup++;
    this.stopPreview();
    this.playback?.close();
    this.playback = null;
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.dismiss();
  }

  private async dial() {
    const service = this.service;
    if (
      !service ||
      !this.start ||
      this.busy ||
      this.inCall ||
      !this.bot ||
      isTaskActivelyWorking(this.bot)
    )
      return;

    this.busy = true;
    this.dismiss();
    this.error = await this.start(
      { provider: service.provider, model: this.model, voice: this.selected },
      service.inputRate,
    );
    this.busy = false;
    if (!this.error)
      this.dialog.value?.close(undefined, { focusOpener: false });
  }

  keyboardNavigationContexts() {
    return (
      this.dialog.value?.keyboardNavigationContexts({
        scroll: (pull) => this.surfaces.scope(pull),
        actionHints: (pull) => this.hints.scope(pull),
      }) ?? []
    );
  }

  private hint(id: string, label: string) {
    return this.hints.button({
      id,
      label,
      action: ACTION_HINT_ACTION.DIALOG_BUTTON,
    });
  }

  private cancel(event: Event) {
    if (this.busy) event.preventDefault();
  }

  private changeLanguage(event: Event) {
    this.stopPreview();
    if (this.list.value) this.list.value.scrollTop = 0;
    this.language = (event.target as HTMLSelectElement).value;
  }

  override render() {
    const status = this.inCall
      ? message(copy.live)
      : this.bot && isTaskActivelyWorking(this.bot)
        ? message(copy.working)
        : "";
    const canStart = this.voice && this.bot && !this.busy && !status;
    return html`
      <caffold-form-dialog
        divided
        ${drawn(this.dialog)}
        .heading=${message(copy.call)}
        .keyboardId=${"voice-dial"}
        .busy=${this.busy}
        @close=${this.dismiss}
        @cancel=${this.cancel}
      >
        ${
          this.bot?.title
            ? html`<p slot="description" class="bot-name"><bdi>${this.bot.title}</bdi></p>`
            : nothing
        }
        <div class="fields">
          <div class="selectors">
            ${this.modelField()}
            ${this.languageField()}
          </div>
          <div class="choice">${message(copy.voice)}${this.voice ? html`<bdi>${this.voice.name || this.voice.id}</bdi>` : nothing}</div>
          ${this.choices()}
          ${status ? html`<p role="status">${status}</p>` : nothing}
          ${this.error ? this.failure() : nothing}
        </div>
        <button
          class="button"
          slot="actions"
          value="cancel"
          ${this.hint("cancel", message(copy.cancel))}
          ?disabled=${this.busy}
        >
          ${inlineIcon("X", "", "icon")}${message(copy.cancel)}
        </button>
        <button
          class="button"
          slot="actions"
          data-emphasis="primary"
          ${this.hint("start", message(copy.start))}
          ?disabled=${!canStart}
          @click=${this.dial}
        >
          ${inlineIcon("Phone", "", "icon")}${message(copy.start)}
        </button>
      </caffold-form-dialog>
    `;
  }

  private modelField() {
    const title = message(copy.model);
    const models = this.services.flatMap((service) =>
      service.models.map(
        (model) => html`
        <option .selected=${this.model === model} value=${model}>
          ${label(service.provider)} · ${model}
        </option>
      `,
      ),
    );
    return html`
      <label>
        ${title}
        <caffold-select>
          <select
            ${this.hints.select({
              id: "model",
              label: title,
              action: ACTION_HINT_ACTION.CONTROL_SELECT_OPEN,
            })}
            ?disabled=${this.busy}
            @change=${(e: Event) => this.choose((e.target as HTMLSelectElement).value)}
          >
            ${models}
          </select>
        </caffold-select>
      </label>
    `;
  }

  private languageField() {
    const title = message(copy.previewLanguage);
    const names = new Intl.DisplayNames([displayLocale()], {
      type: "language",
    });
    return html`
      <label class="language">
        ${title}
        <caffold-select>
          <select
            ${this.hints.select({
              id: "language",
              label: title,
              action: ACTION_HINT_ACTION.CONTROL_SELECT_OPEN,
            })}
            ?disabled=${this.busy}
            @change=${this.changeLanguage}
          >
            ${this.languages.map(
              (language) => html`
              <option .selected=${language === this.language} value=${language}>
                ${names.of(language)}
              </option>
            `,
            )}
          </select>
        </caffold-select>
      </label>
    `;
  }

  private choices() {
    const names = new Intl.DisplayNames([displayLocale()], {
      type: "language",
    });
    return html`
      <div class="list"
        ${drawn(this.list)}
        ${this.surfaces.surface({ id: "voices", label: () => message(copy.voice), clipRoots: () => [this.list.value] })}
      >
        ${!this.error && !this.voices.length ? html`<caffold-loading-text>${message(copy.loading)}</caffold-loading-text>` : nothing}
        ${repeat(
          prioritize(this.voices, this.language),
          (voice) => voice.id,
          (voice) => this.option(voice, names),
        )}
      </div>
    `;
  }

  private option(voice: Voice, languages: Intl.DisplayNames) {
    const { id } = voice;
    const name = voice.name || id;
    const info = voiceInfo(voice, languages);
    const selected = id === this.selected;
    const sample =
      this.previewing?.voice === id ? this.previewing.sample : null;
    const waiting = sample && !sample.chunks.length;
    const action = waiting ? copy.generating : sample ? copy.stop : copy.play;
    const play = `${message(action)} ${name}`;
    return html`
      <div class="option" ?data-selected=${selected}>
        <button
          ${this.hint(`select:${id}`, [name, info].filter(Boolean).join(" · "))}
          class="pick"
          aria-pressed=${selected}
          ?disabled=${this.busy}
          @click=${() => {
            this.selected = id;
          }}
        >
          ${inlineIcon(selected ? "Check" : "AudioLines", "", "icon")}
          <span class="details">
            <span class="name"><bdi>${name}</bdi>${info ? html`<bdi class="info">${info}</bdi>` : nothing}</span>
            ${voice.description ? html`<bdi class="description">${voice.description}</bdi>` : nothing}
          </span>
        </button>
        <button
          class="play"
          ?disabled=${this.busy}
          ${this.hint(`play:${id}`, play)}
          aria-label=${play}
          title=${play}
          @click=${() => this.preview(id)}
        >
          ${
            waiting
              ? inlineIcon("LoaderCircle", "", "icon spinner")
              : inlineIcon(sample ? "Square" : "Play", "", "icon")
          }
        </button>
      </div>
      ${this.failed?.voice === id ? html`<small role="alert">${serviceFailure(this.failed.reason) ?? message(copy.previewFailed)}</small>` : nothing}
    `;
  }

  private failure() {
    const retry = message(copy.retry);
    return html`
      <p role="alert">
        ${this.error}
        ${
          this.voices.length
            ? nothing
            : html`
          <button
            class="button"
            ${this.hint("retry", retry)}
            @click=${() => this.choose(this.model)}
          >${inlineIcon("RefreshCw", "", "icon")}${retry}</button>
        `
        }
      </p>
    `;
  }
}

// HTTP chunks can split a 16-bit PCM sample between its two bytes.
async function* sampleChunks(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error();

  let carry: number | undefined;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;

    let bytes = value;
    if (carry !== undefined) {
      bytes = new Uint8Array(value.length + 1);
      bytes[0] = carry;
      bytes.set(value, 1);
    }
    const length = bytes.length - (bytes.length % 2);
    carry = bytes[length];
    if (length) yield bytes.slice(0, length).buffer;
  }
  if (carry !== undefined) throw new Error();
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-call-dial": CallDial;
  }
}
