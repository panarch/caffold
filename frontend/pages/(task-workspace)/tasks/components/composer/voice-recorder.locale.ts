import type { Messages } from "#app/localization.js";

export const copy = {
  voiceInputRequiresHTTPSOrLocalhost: {
    en: "Voice input requires HTTPS or localhost.",
    ko: "음성 입력에는 HTTPS 또는 localhost가 필요합니다.",
    ja: "音声入力にはHTTPSまたはlocalhostが必要です。",
  },
  browserDoesNotSupportMicrophoneCapture: {
    en: "This browser does not support microphone capture.",
    ko: "이 브라우저는 마이크 녹음을 지원하지 않습니다.",
    ja: "このブラウザはマイクキャプチャをサポートしていません。",
  },
  browserDoesNotSupportWebAudioCapture: {
    en: "This browser does not support Web Audio capture.",
    ko: "이 브라우저는 Web Audio 녹음을 지원하지 않습니다.",
    ja: "このブラウザはWebオーディオキャプチャをサポートしていません。",
  },
  browserDoesNotSupportAudioWorkletCapture: {
    en: "This browser does not support AudioWorklet capture.",
    ko: "이 브라우저는 AudioWorklet 녹음을 지원하지 않습니다.",
    ja: "このブラウザはAudioWorkletキャプチャをサポートしていません。",
  },
  voiceRecordingAlreadyActive: {
    en: "Voice recording is already active.",
    ko: "이미 녹음 중입니다.",
    ja: "音声録音はすでにアクティブになっています。",
  },
  voiceRecordingNotActive: {
    en: "Voice recording is not active.",
    ko: "현재 녹음 중이 아닙니다.",
    ja: "音声録音はアクティブになっていません。",
  },
  recordingDidNotContainAnyAudio: {
    en: "The recording did not contain any audio.",
    ko: "녹음에 오디오가 없습니다.",
    ja: "録音にはオーディオが含まれていませんでした。",
  },
  microphoneSampleRateNotSupported: {
    en: "The microphone sample rate is not supported.",
    ko: "이 마이크의 샘플링 레이트는 지원하지 않습니다.",
    ja: "マイクサンプリングレートはサポートされていません。",
  },
} satisfies Messages;
