import { getVoiceStatus, transcribeVoice } from "#app/api.js";
import { displayFailure, localizedError } from "#app/localization.js";
import { copy } from "./voice-input.locale.js";
import { VoiceRecorder, voiceCaptureFailure } from "./voice-recorder.js";

export interface VoiceInputSnapshot {
  readonly phase:
    | "checking"
    | "unavailable"
    | "notReady"
    | "idle"
    | "error"
    | "requesting"
    | "recording"
    | "transcribing";
  readonly ready: boolean;
  readonly error: string;
  readonly maxRecordingSeconds: number;
  readonly elapsedSeconds: number;
}

type Phase = VoiceInputSnapshot["phase"];

type Event =
  | "check"
  | "unsupported"
  | "ready"
  | "notReady"
  | "failed"
  | "start"
  | "started"
  | "finish"
  | "transcribed"
  | "cancel";

// A status check may replace another check. One recording owns permission,
// capture and transcription until it finishes or the Composer lets it go.
const EDGES: Record<Phase, Partial<Record<Event, Phase>>> = {
  checking: {
    check: "checking",
    unsupported: "unavailable",
    ready: "idle",
    notReady: "notReady",
    failed: "error",
  },
  unavailable: { check: "checking" },
  notReady: { check: "checking" },
  idle: { check: "checking", start: "requesting" },
  error: { check: "checking", start: "requesting" },
  requesting: { started: "recording", failed: "error", cancel: "idle" },
  recording: { finish: "transcribing", cancel: "idle" },
  transcribing: {
    transcribed: "idle",
    notReady: "notReady",
    failed: "error",
    cancel: "idle",
  },
};

const DEFAULT_MAX_RECORDING_SECONDS = 5 * 60;

interface VoiceInputHost {
  capturing(until: AbortSignal): void;
  changed(): void;
  elapsedChanged(): void;
  levelChanged(level: number): void;
}

interface Recording {
  recorder: VoiceRecorder;
  capture: AbortController;
  transcription: AbortController;
  insertTranscript(text: string): void;
}

/** The voice settings read and recording that belong to one Composer. */
export class VoiceInput {
  private state: VoiceInputSnapshot = {
    phase: "checking",
    ready: false,
    error: "",
    maxRecordingSeconds: DEFAULT_MAX_RECORDING_SECONDS,
    elapsedSeconds: 0,
  };
  private statusRequest: AbortController | null = null;
  private recording: Recording | null = null;
  private readonly settingsChanged = () => {
    if (this.state.phase !== "unavailable") void this.checkStatus();
  };

  constructor(private readonly host: VoiceInputHost) {}

  get snapshot() {
    return this.state;
  }

  connect() {
    window.addEventListener(
      "caffold:voice-settings-changed",
      this.settingsChanged,
    );
    return this.checkStatus();
  }

  disconnect() {
    window.removeEventListener(
      "caffold:voice-settings-changed",
      this.settingsChanged,
    );
    this.statusRequest?.abort();
    this.statusRequest = null;
    this.discardRecording();
  }

  async start(insertTranscript: Recording["insertTranscript"]) {
    if (!this.state.ready || !this.move("start", { elapsedSeconds: 0 })) {
      return;
    }

    const recorder = new VoiceRecorder({
      maxSeconds: this.state.maxRecordingSeconds,
      onElapsed: (elapsedSeconds) => {
        if (this.recording?.recorder !== recorder) return;
        this.state = { ...this.state, elapsedSeconds };
        this.host.elapsedChanged();
      },
      onLevel: (level) => {
        if (this.recording?.recorder === recorder) {
          this.host.levelChanged(level);
        }
      },
      onLimit: () => {
        if (this.recording?.recorder === recorder) void this.finish();
      },
    });

    const recording = {
      recorder,
      capture: new AbortController(),
      transcription: new AbortController(),
      insertTranscript,
    };
    this.recording = recording;
    this.host.changed();
    if (this.recording !== recording) return;
    try {
      this.host.capturing(recording.capture.signal);
      await recorder.start();
    } catch (error) {
      if (this.recording !== recording) return;
      this.recording = null;
      recording.capture.abort();
      this.move("failed", { failure: captureError(error) });
      this.host.changed();
      return;
    }
    if (this.recording !== recording) return;
    this.move("started");
    this.host.changed();
  }

  async finish(afterTranscript?: () => void) {
    const recording = this.recording;
    if (!recording || !this.move("finish")) return;
    this.host.changed();

    let text: string;
    try {
      const wav = await recording.recorder
        .stop()
        .finally(() => recording.capture.abort());
      if (this.recording !== recording) return;
      const response = await transcribeVoice(
        wav,
        recording.transcription.signal,
      );
      if (this.recording !== recording) return;
      text = response.text.trim();
      if (!text) throw localizedError(copy.noSpeechWasDetectedInRecording);
    } catch (error) {
      if (this.recording !== recording) return;
      this.recording = null;
      const failure = displayFailure(error, copy.couldNotTranscribeRecording, {
        allowEmpty: true,
      });
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "voice_provider_not_ready"
      ) {
        this.move("notReady", {
          ready: false,
          failure,
          elapsedSeconds: 0,
        });
      } else {
        this.move("failed", { failure, elapsedSeconds: 0 });
      }
      this.host.changed();
      return;
    }

    this.recording = null;
    recording.insertTranscript(text);
    this.move("transcribed", { elapsedSeconds: 0 });
    this.host.changed();
    afterTranscript?.();
  }

  cancel() {
    if (this.discardRecording()) this.host.changed();
  }

  private discardRecording() {
    const recording = this.recording;
    if (!recording) return false;
    this.recording = null;
    recording.capture.abort();
    recording.transcription.abort();
    // Once finishing, stop() already owns releasing the microphone.
    if (this.state.phase !== "transcribing") void recording.recorder.cancel();
    return this.move("cancel", { elapsedSeconds: 0 });
  }

  private async checkStatus() {
    if (!this.move("check")) return;
    this.statusRequest?.abort();
    this.statusRequest = null;
    const failure = voiceCaptureFailure();
    if (failure) {
      this.move("unsupported", { ready: false, failure });
      this.host.changed();
      return;
    }

    const request = new AbortController();
    this.statusRequest = request;
    this.host.changed();
    try {
      const response = await getVoiceStatus(request.signal);
      if (request.signal.aborted) return;
      const ready = response.ready === true;
      this.move(ready ? "ready" : "notReady", {
        ready,
        maxRecordingSeconds:
          Number.isFinite(response.maxRecordingSeconds) &&
          response.maxRecordingSeconds > 0
            ? response.maxRecordingSeconds
            : DEFAULT_MAX_RECORDING_SECONDS,
      });
    } catch (error) {
      if (request.signal.aborted) return;
      this.move("failed", {
        failure: displayFailure(error, copy.voiceInputUnavailable, {
          allowEmpty: true,
        }),
      });
    }
    this.statusRequest = null;
    this.host.changed();
  }

  private move(
    event: Event,
    {
      failure,
      ...patch
    }: Partial<Omit<VoiceInputSnapshot, "phase" | "error">> & {
      failure?: Pick<Error, "message">;
    } = {},
  ) {
    const phase = EDGES[this.state.phase][event];
    if (!phase) return false;
    this.state = {
      ...this.state,
      ...patch,
      phase,
      get error() {
        return failure?.message ?? "";
      },
    };
    return true;
  }
}

function captureError(error: unknown) {
  const known = error instanceof Error || error instanceof DOMException;
  const name = known ? error.name : "";
  if (name === "NotAllowedError") {
    return localizedError(
      copy.microphoneAccessWasDeniedAllowItInBrowserSettings,
    );
  }
  if (name === "NotFoundError") {
    return localizedError(copy.noMicrophoneWasFoundOnDevice);
  }
  if (name === "NotReadableError") {
    return localizedError(copy.microphoneBusyOrUnavailable);
  }
  return known ? error : localizedError(copy.couldNotStartMicrophoneCapture);
}
