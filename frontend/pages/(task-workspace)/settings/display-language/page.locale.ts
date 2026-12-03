import type { Messages } from "#app/localization.js";

export const copy = {
  description: {
    en: "This language applies to every screen on this Caffold host.",
    ko: "이 Caffold 호스트에 연결된 모든 화면에 적용됩니다.",
    ja: "この Caffold ホストに接続しているすべての画面に適用されます。",
    es: "Este idioma se aplica a todas las pantallas conectadas a este servidor de Caffold.",
  },
  saveFailed: {
    en: "Could not save the display language. Choose a language to try again.",
    ko: "표시 언어를 저장하지 못했습니다. 언어를 다시 선택해 주세요.",
    ja: "表示言語を保存できませんでした。言語を選び直してください。",
    es: "No se pudo guardar el idioma de la interfaz. Selecciónalo de nuevo para reintentar.",
  },
  unavailable: {
    en: "Could not read the host's display language.",
    ko: "호스트의 표시 언어를 불러오지 못했습니다.",
    ja: "ホストの表示言語を読み込めませんでした。",
    es: "No se pudo leer el idioma de la interfaz del servidor.",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行", es: "Reintentar" },
} satisfies Messages;
