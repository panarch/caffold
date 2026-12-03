import type { Messages } from "#app/localization.js";

export const copy = {
  terminalInput: {
    en: "Terminal input",
    ko: "터미널 입력",
    ja: "ターミナル入力",
    es: "Entrada terminal",
  },
  hrefDidNotLoadStatus: {
    en: "{href} did not load ({status}).",
    ko: "{href}을(를) 불러오지 못했습니다({status}).",
    ja: "{href}を読み込めませんでした（{status}）。",
    es: "No se pudo cargar {href} ({status}).",
  },
} satisfies Messages;
