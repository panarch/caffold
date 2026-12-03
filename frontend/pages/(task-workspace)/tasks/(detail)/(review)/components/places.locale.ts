import type { Messages } from "#app/localization.js";

export const copy = {
  references: { en: "References", ko: "참조", ja: "参考文献" },
  definitions: { en: "Definitions", ko: "정의", ja: "定義" },
  noReferencesFound: {
    en: "No references found.",
    ko: "참조를 찾지 못했습니다.",
    ja: "参照が見つかりません。",
  },
  noDefinitionFound: {
    en: "No definition found.",
    ko: "정의를 찾지 못했습니다.",
    ja: "定義が見つかりません。",
  },
  closeTitle: {
    en: "Close {title}",
    ko: "{title} 닫기",
    ja: "{title}を閉じる",
  },
  places: { en: "Places", ko: "위치", ja: "場所" },
  askingLanguageServer: {
    en: "Asking the language server",
    ko: "언어 서버에 요청 중",
    ja: "言語サーバーに問い合わせる",
  },
  fileNameLineLine: {
    en: "{fileName}, line {line}",
    ko: "{fileName}, {line}행",
    ja: "{fileName}、ライン{line}",
  },
} satisfies Messages;
