import type { Messages } from "#app/localization.js";

export const copy = {
  references: { en: "References", ko: "참조" },
  definitions: { en: "Definitions", ko: "정의" },
  noReferencesFound: {
    en: "No references found.",
    ko: "참조를 찾지 못했습니다.",
  },
  noDefinitionFound: {
    en: "No definition found.",
    ko: "정의를 찾지 못했습니다.",
  },
  closeTitle: { en: "Close {title}", ko: "{title} 닫기" },
  places: { en: "Places", ko: "위치" },
  askingLanguageServer: {
    en: "Asking the language server",
    ko: "언어 서버에 요청 중",
  },
  fileNameLineLine: {
    en: "{fileName}, line {line}",
    ko: "{fileName}, {line}행",
  },
} satisfies Messages;
