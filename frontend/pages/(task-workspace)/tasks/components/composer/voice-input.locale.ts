import type { Messages } from "#app/localization.js";

export const copy = {
  noSpeechWasDetectedInRecording: {
    en: "No speech was detected in the recording.",
    ko: "녹음에서 음성을 감지하지 못했습니다.",
    ja: "録音から音声は検出されませんでした。",
    es: "No se detectó ningún discurso en la grabación.",
  },
  couldNotTranscribeRecording: {
    en: "Could not transcribe the recording.",
    ko: "녹취를 텍스트로 변환하지 못했습니다.",
    ja: "録音を転写できませんでした。",
    es: "No se pudo transcribir la grabación.",
  },
  voiceInputUnavailable: {
    en: "Voice input is unavailable.",
    ko: "음성 입력을 사용할 수 없습니다.",
    ja: "音声入力は使用できません。",
    es: "La entrada de voz no está disponible.",
  },
  microphoneAccessWasDeniedAllowItInBrowserSettings: {
    en: "Microphone access was denied. Allow it in the browser settings and try again.",
    ko: "마이크 접근이 거부되었습니다. 브라우저 설정에서 마이크를 허용한 뒤 다시 시도하세요.",
    ja: "マイクへのアクセスが拒否されました。ブラウザの設定で許可し、もう一度お試しください。",
    es: "Se negó el acceso al micrófono. Permítalo en la configuración del navegador y inténtelo de nuevo.",
  },
  noMicrophoneWasFoundOnDevice: {
    en: "No microphone was found on this device.",
    ko: "이 기기에서 마이크를 찾지 못했습니다.",
    ja: "このデバイスにはマイクが見つかりませんでした。",
    es: "No se encontró ningún micrófono en este dispositivo.",
  },
  microphoneBusyOrUnavailable: {
    en: "The microphone is busy or unavailable.",
    ko: "마이크를 사용 중이거나 사용할 수 없습니다.",
    ja: "マイクが忙しく、または使用できません。",
    es: "El micrófono está ocupado o no está disponible.",
  },
  couldNotStartMicrophoneCapture: {
    en: "Could not start microphone capture.",
    ko: "마이크 녹음을 시작하지 못했습니다.",
    ja: "マイクキャプチャを開始できませんでした。",
    es: "No se pudo iniciar la captura del micrófono.",
  },
} satisfies Messages;
