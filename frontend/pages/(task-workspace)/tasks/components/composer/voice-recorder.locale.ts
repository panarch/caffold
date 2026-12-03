import type { Messages } from "#app/localization.js";

export const copy = {
  voiceInputRequiresHTTPSOrLocalhost: {
    en: "Voice input requires HTTPS or localhost.",
    ko: "음성 입력에는 HTTPS 또는 localhost가 필요합니다.",
  },
  browserDoesNotSupportMicrophoneCapture: {
    en: "This browser does not support microphone capture.",
    ko: "이 브라우저는 마이크 녹음을 지원하지 않습니다.",
  },
  browserDoesNotSupportWebAudioCapture: {
    en: "This browser does not support Web Audio capture.",
    ko: "이 브라우저는 Web Audio 녹음을 지원하지 않습니다.",
  },
  browserDoesNotSupportAudioWorkletCapture: {
    en: "This browser does not support AudioWorklet capture.",
    ko: "이 브라우저는 AudioWorklet 녹음을 지원하지 않습니다.",
  },
  voiceRecordingAlreadyActive: {
    en: "Voice recording is already active.",
    ko: "이미 녹음 중입니다.",
  },
  voiceRecordingNotActive: {
    en: "Voice recording is not active.",
    ko: "현재 녹음 중이 아닙니다.",
  },
  recordingDidNotContainAnyAudio: {
    en: "The recording did not contain any audio.",
    ko: "녹음에 오디오가 없습니다.",
  },
  microphoneSampleRateNotSupported: {
    en: "The microphone sample rate is not supported.",
    ko: "이 마이크의 샘플링 레이트는 지원하지 않습니다.",
  },
} satisfies Messages;
