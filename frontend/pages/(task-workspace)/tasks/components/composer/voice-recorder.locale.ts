import type { Messages } from "#app/localization.js";

export const copy = {
  voiceInputRequiresHTTPSOrLocalhost: {
    en: "Voice input requires HTTPS or localhost.",
    ko: "음성 입력에는 HTTPS 또는 localhost가 필요합니다.",
    ja: "音声入力にはHTTPSまたはlocalhostが必要です。",
    es: "La entrada de voz requiere HTTPS o localhost.",
  },
  browserDoesNotSupportMicrophoneCapture: {
    en: "This browser does not support microphone capture.",
    ko: "이 브라우저는 마이크 녹음을 지원하지 않습니다.",
    ja: "このブラウザはマイクキャプチャをサポートしていません。",
    es: "Este navegador no admite la captura del micrófono.",
  },
  browserDoesNotSupportWebAudioCapture: {
    en: "This browser does not support Web Audio capture.",
    ko: "이 브라우저는 Web Audio 녹음을 지원하지 않습니다.",
    ja: "このブラウザはWebオーディオキャプチャをサポートしていません。",
    es: "Este navegador no admite la captura de audio web.",
  },
  browserDoesNotSupportAudioWorkletCapture: {
    en: "This browser does not support AudioWorklet capture.",
    ko: "이 브라우저는 AudioWorklet 녹음을 지원하지 않습니다.",
    ja: "このブラウザはAudioWorkletキャプチャをサポートしていません。",
    es: "Este navegador no admite la captura de AudioWorklet.",
  },
  voiceRecordingAlreadyActive: {
    en: "Voice recording is already active.",
    ko: "이미 녹음 중입니다.",
    ja: "音声録音はすでにアクティブになっています。",
    es: "La grabación de voz ya está activa.",
  },
  voiceRecordingNotActive: {
    en: "Voice recording is not active.",
    ko: "현재 녹음 중이 아닙니다.",
    ja: "音声録音はアクティブになっていません。",
    es: "La grabación de voz no está activa.",
  },
  recordingDidNotContainAnyAudio: {
    en: "The recording did not contain any audio.",
    ko: "녹음에 오디오가 없습니다.",
    ja: "録音にはオーディオが含まれていませんでした。",
    es: "La grabación no contenía ningún audio.",
  },
  microphoneSampleRateNotSupported: {
    en: "The microphone sample rate is not supported.",
    ko: "이 마이크의 샘플링 레이트는 지원하지 않습니다.",
    ja: "マイクサンプリングレートはサポートされていません。",
    es: "La tasa de muestreo del micrófono no es compatible.",
  },
} satisfies Messages;
