import { LiveSpeaker } from "./audio/live-speaker.js";
import { CallPicture } from "./audio/picture.js";
import type { Active } from "./model.js";

export class Playback {
  readonly context = new AudioContext();
  private next = 0;
  private onIdle?: () => void;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private readonly volume?: GainNode;
  private readonly analyser?: AnalyserNode;
  private speaker?: HTMLAudioElement;
  private live?: LiveSpeaker;
  private useLive = false;
  private readonly timer?: number;

  // Previews have no meter and connect directly to the destination.
  constructor(onLevel?: (level: number) => void) {
    if (!onLevel) return;
    const analyser = this.context.createAnalyser();
    this.volume = this.context.createGain();
    this.volume.connect(analyser);
    this.analyser = analyser;
    this.useLive =
      /Android/i.test(navigator.userAgent) && LiveSpeaker.supported();
    if (!this.useLive) this.openStream(analyser);

    const samples = new Float32Array(analyser.fftSize);
    this.timer = window.setInterval(() => {
      if (!this.sources.size) return onLevel(0);
      analyser.getFloatTimeDomainData(samples);
      let power = 0;
      for (const sample of samples) power += sample * sample;
      const rms = Math.sqrt(power / samples.length);
      onLevel(Math.min(1, Math.sqrt(rms) * 2));
    }, 100);
  }

  // Only the incoming audio analyser feeds the live player. A failure
  // switches this call back to the stream without restarting capture.
  startLive() {
    const voice = this.analyser;
    if (!voice || !this.useLive || this.live) return;
    const fallback = () => {
      this.useLive = false;
      this.releaseSpeaker();
      this.openStream(voice);
      void this.resume().catch(() => {});
    };
    try {
      this.live = new LiveSpeaker(voice, fallback);
      this.speaker = this.live.player;
      this.live.start();
    } catch {
      fallback();
    }
  }

  private openStream(voice: AnalyserNode) {
    const sink = this.context.createMediaStreamDestination();
    voice.connect(sink);
    this.speaker = new Audio();
    this.speaker.srcObject = sink.stream;
  }

  async resume() {
    const speaker = this.speaker;
    if (speaker?.paused) {
      void speaker.play().catch(() => {
        if (speaker !== this.speaker || this.live) return;
        // Preserve direct playback if this browser rejects the media stream.
        this.releaseSpeaker();
        this.analyser?.connect(this.context.destination);
      });
    }
    if (this.context.state !== "running") await this.context.resume();
  }

  // An element can pause after the page is hidden while its context keeps
  // running. Try once per transition so a persistent interruption wins.
  watchHiddenPause(recover: () => void) {
    const speaker = this.speaker;
    if (!speaker) return;
    speaker.onpause = null;
    if (document.visibilityState !== "hidden") return;
    speaker.onpause = () => {
      speaker.onpause = null;
      if (speaker.paused && this.context.state === "running") recover();
    };
  }

  // One gain for playing and queued speech, upstream of both output routes.
  duck(active: boolean) {
    this.volume?.gain.setTargetAtTime(
      active ? 0.12 : 1,
      this.context.currentTime,
      0.04,
    );
  }

  play(pcm: ArrayBuffer) {
    if (!pcm.byteLength) {
      this.stop();
      // Barge-in discards buffered speech but the call is still live.
      this.startLive();
      return;
    }

    this.startLive();
    const samples = new Int16Array(pcm);
    const buffer = this.context.createBuffer(1, samples.length, 24000);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.volume ?? this.context.destination);
    this.sources.add(source);
    source.onended = () => {
      if (!this.sources.delete(source) || this.sources.size) return;
      const done = this.onIdle;
      this.onIdle = undefined;
      done?.();
    };
    const at = Math.max(this.next, this.context.currentTime);
    source.start(at);
    this.next = at + buffer.duration;
  }

  // A preview can finish downloading before the last queued sample plays.
  whenIdle(done: () => void) {
    if (this.sources.size) this.onIdle = done;
    else done();
  }

  stop() {
    // Discard already encoded speech too, including on barge-in.
    if (this.live) this.releaseSpeaker();
    this.onIdle = undefined;
    for (const s of this.sources) s.stop();
    this.sources.clear();
    this.next = 0;
  }

  close() {
    window.clearInterval(this.timer);
    this.stop();
    this.releaseSpeaker();
    void this.context.close();
  }

  private releaseSpeaker() {
    const speaker = this.speaker;
    if (!speaker) return;
    this.speaker = undefined;
    if (this.live) {
      this.live.close();
      this.live = undefined;
      return;
    }
    this.analyser?.disconnect();
    speaker.onpause = null;
    speaker.pause();
    if (speaker.srcObject instanceof MediaStream)
      for (const track of speaker.srcObject.getTracks()) track.stop();
    speaker.srcObject = null;
  }
}

// A preview opened during a call must leave the active microphone alone.
export function useAudioSession(type: "playback" | "play-and-record") {
  const session = (navigator as Navigator & { audioSession?: { type: string } })
    .audioSession;
  if (!session || session.type === type || session.type === "play-and-record")
    return;
  const previous = session.type;
  session.type = type;
  return () => {
    if (session.type === type) session.type = previous;
  };
}

export class CallAudio {
  private readonly output: Playback;
  private restoreSession?: () => void;
  private readonly onChange: () => void;
  private input: MediaStreamAudioSourceNode | null = null;
  private ringback?: AudioBufferSourceNode;
  private deviceRequest = 0;
  devices: MediaDeviceInfo[] = [];
  private mic: AudioWorkletNode | null = null;
  private socket: WebSocket | null = null;
  private retry = 0;
  private lostAt = 0;
  private closed = false;
  private active: Active | null = null;
  private readonly callPicture: CallPicture;
  private dictations = 0;
  private inputPeak = 0;
  private screenLock?: Promise<WakeLockSentinel | null>;

  private constructor(
    onLevel: (voice: number, mic: number) => void,
    onChange: () => void,
  ) {
    this.onChange = onChange;
    this.callPicture = new CallPicture(onChange);
    this.output = new Playback((voice) => {
      onLevel(voice, Math.sqrt(this.inputPeak / 32768));
      this.inputPeak = 0;
      this.callPicture.paint?.();
    });
  }

  static async prepare(
    rate: number,
    onLevel: (voice: number, mic: number) => void,
    onChange: () => void,
  ) {
    // Android chooses the volume stream when it opens output. Open the
    // communication input first so both sides use the same audio mode.
    const stream = await openMicrophone();
    let audio: CallAudio | undefined;
    try {
      audio = new CallAudio(onLevel, onChange);
      audio.useInput(stream);
      await audio.prepareWorklet(rate);
      return audio;
    } catch (error) {
      if (!audio?.input) {
        for (const track of stream.getTracks()) track.stop();
      }
      audio?.close();
      throw error;
    }
  }

  get callId() {
    return this.active?.callId;
  }

  get picture() {
    return !this.closed && CallPicture.supported() ? this.callPicture : null;
  }

  get deviceId() {
    return this.input?.mediaStream.getAudioTracks()[0]?.getSettings().deviceId;
  }

  private async prepareWorklet(rate: number) {
    const context = this.output.context;
    this.restoreSession = useAudioSession("play-and-record");
    await this.output.resume();
    await context.audioWorklet.addModule(
      "/assets/pages/(task-workspace)/voice-chat/audio/voice-worklet.js",
    );
    this.mic = new AudioWorkletNode(context, "call-pcm", {
      numberOfOutputs: 0,
      processorOptions: { rate },
    });
    this.mic.port.onmessage = ({ data }: { data: Int16Array }) => {
      const socket = this.socket;
      if (
        this.active?.status === "live" &&
        !this.dictations &&
        !this.active.muted &&
        socket?.readyState === WebSocket.OPEN &&
        socket.bufferedAmount < 96000
      ) {
        socket.send(data);
        // Only measure frames actually sent, on the same clock as the speaker.
        for (const sample of data)
          this.inputPeak = Math.max(this.inputPeak, Math.abs(sample));
      }
    };
    this.input?.connect(this.mic);
  }

  attach(active: Active, owner: string) {
    if (this.closed) return;
    this.sync(active);
    if (active.status === "connecting")
      this.ringback = startRingback(this.output.context);
    this.output.context.onstatechange = this.resumeAudio;
    document.addEventListener("visibilitychange", this.visibilityChanged);
    this.output.watchHiddenPause(this.resumeAudio);
    navigator.mediaDevices.addEventListener(
      "devicechange",
      this.refreshDevices,
    );
    void this.refreshDevices();

    const connect = () => {
      if (this.closed) return;
      const url = new URL(`/api/calls/${active.callId}/socket`, location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      this.socket = ws;
      ws.onopen = () => ws.send(owner);
      ws.onmessage = ({ data }) => {
        this.lostAt = 0;
        if (this.active?.status === "live" && data instanceof ArrayBuffer)
          this.output.play(data);
      };
      ws.onclose = ({ wasClean }) => {
        if (this.closed) return;
        this.lostAt ||= Date.now();
        // End capture even when a background window has suspended its SSE stream.
        if (wasClean || Date.now() - this.lostAt >= 15000) {
          this.close();
          return;
        }
        this.output.stop();
        this.retry = window.setTimeout(connect, 900);
      };
    };

    connect();
  }

  private readonly visibilityChanged = () => {
    this.syncScreenLock();
    this.output.watchHiddenPause(this.resumeAudio);
    this.resumeAudio();
  };

  // The mic worklet and remote playback share one audio clock. A browser
  // interruption can stop both while the call socket is still connected.
  private readonly resumeAudio = () => {
    if (this.closed || this.active?.paused) return;
    void this.output.resume().catch(() => {
      // A platform interruption may persist until the page is visible again.
    });
  };

  private readonly refreshDevices = async () => {
    const request = ++this.deviceRequest;
    const devices = await navigator.mediaDevices
      .enumerateDevices()
      .catch(() => []);
    if (this.closed || request !== this.deviceRequest) return;
    this.devices = devices.filter(
      (device) =>
        device.kind === "audioinput" && device.deviceId && device.label,
    );
    this.onChange();
  };

  // On phones that pair input and output, choosing the mic also routes playback.
  // Keep the old input until its replacement is ready on the same worklet.
  async changeDevice(deviceId?: string) {
    const stream = await openMicrophone(deviceId);
    if (this.closed) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    this.useInput(stream);
  }

  private useInput(stream: MediaStream) {
    this.syncInput(stream);
    const input = this.output.context.createMediaStreamSource(stream);
    this.releaseInput();
    this.input = input;
    stream.getAudioTracks()[0].onunmute = this.resumeAudio;
    if (this.mic) input.connect(this.mic);
  }

  // Keep capture on the track. WebKit can mute the whole page via Media
  // Session and then reject an unmute outside the original user gesture.
  private syncInput(stream: MediaStream) {
    for (const track of stream.getAudioTracks())
      track.enabled =
        this.active?.status === "live" &&
        !this.active.muted &&
        !this.dictations;
  }

  // Suppress only this window's call input. Keep the live socket, events
  // and the caller's current mute and pause choices intact.
  duringDictation(until: AbortSignal) {
    if (this.closed || until.aborted) return;
    this.dictations++;
    this.inputPeak = 0;
    if (this.input) this.syncInput(this.input.mediaStream);
    this.output.duck(true);
    until.addEventListener(
      "abort",
      () => {
        this.dictations--;
        if (this.closed || this.dictations) return;
        if (this.input) this.syncInput(this.input.mediaStream);
        this.output.duck(false);
      },
      { once: true },
    );
  }

  private releaseInput() {
    if (!this.input) return;
    this.input.disconnect();
    for (const track of this.input.mediaStream.getTracks()) {
      track.onunmute = null;
      track.stop();
    }
    this.input = null;
  }

  control(update: { mute: boolean } | { pause: boolean }) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(update));
    if ("pause" in update && update.pause) this.output.stop();
  }

  sync(state: Active | null) {
    if (this.closed) return;
    const wasLive = this.active?.status === "live";
    this.active = state;
    if (state?.status !== "connecting") this.stopRingback();
    if (state?.status !== "live" || state.muted) this.inputPeak = 0;
    if (this.input) this.syncInput(this.input.mediaStream);
    this.reportMediaState(state);
    this.syncScreenLock();
    if (state?.status !== "live") this.output.stop();
    else if (!wasLive) {
      this.output.startLive();
      this.resumeAudio();
    }
  }

  private syncScreenLock() {
    if (
      !this.closed &&
      this.active?.status === "live" &&
      document.visibilityState === "visible"
    ) {
      // Request once per visible stretch of the call, even if the OS declines.
      this.screenLock ??= navigator.wakeLock
        ?.request("screen")
        .catch(() => null);
      return;
    }

    // A late grant belongs to this request, even if the call has resumed.
    void this.screenLock?.then((lock) => lock?.release()).catch(() => {});
    this.screenLock = undefined;
  }

  private reportMediaState(state: Active | null) {
    const media = navigator.mediaSession;
    if (!media) return;
    media.playbackState = !state ? "none" : state.paused ? "paused" : "playing";
  }

  private stopRingback() {
    this.ringback?.stop();
    this.ringback = undefined;
  }

  close() {
    if (this.closed) return;

    this.closed = true;
    this.callPicture.close();
    this.syncScreenLock();
    window.clearTimeout(this.retry);
    document.removeEventListener("visibilitychange", this.visibilityChanged);
    this.output.context.onstatechange = null;
    navigator.mediaDevices?.removeEventListener(
      "devicechange",
      this.refreshDevices,
    );
    this.stopRingback();
    this.releaseInput();
    this.mic?.port.close();
    this.mic?.disconnect();
    this.socket?.close();
    this.output.close();
    if (this.active) this.reportMediaState(null);
    this.restoreSession?.();
  }
}

function openMicrophone(deviceId?: string) {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
    },
  });
}

// Loop one bar on the audio clock. Its final two seconds are silent.
function startRingback(context: AudioContext) {
  const rate = 24000;
  const buffer = context.createBuffer(1, rate * 3, rate);
  const samples = buffer.getChannelData(0);
  const notes = [330, 392, 440, 392, 330];
  for (const [index, hz] of notes.entries()) {
    const start = Math.round(index * 0.17 * rate);
    const length = index === notes.length - 1 ? 0.32 : 0.21;
    const decay = length * 0.54;
    for (let i = 0; i < length * rate; i++) {
      const t = i / rate;
      const gain =
        t < 0.045
          ? (0.1 * t) / 0.045
          : t < decay
            ? 0.1 - (0.015 * (t - 0.045)) / (decay - 0.045)
            : (0.085 * (length - t)) / (length - decay);
      samples[start + i] += gain * Math.sin(2 * Math.PI * hz * t);
    }
  }
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.connect(context.destination);
  source.start();
  return source;
}
