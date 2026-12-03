import type { Messages } from "#app/localization.js";

export const copy = {
  terminalInput: { en: "Terminal input", ko: "터미널 입력" },
  hrefDidNotLoadStatus: {
    en: "{href} did not load ({status}).",
    ko: "{href}을(를) 불러오지 못했습니다({status}).",
  },
} satisfies Messages;
