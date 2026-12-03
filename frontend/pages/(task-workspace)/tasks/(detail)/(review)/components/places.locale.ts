import type { Messages } from "#app/localization.js";

export const copy = {
  references: {
    en: "References",
    ko: "참조",
    ja: "参考文献",
    es: "Referencias",
  },
  definitions: {
    en: "Definitions",
    ko: "정의",
    ja: "定義",
    es: "Definiciones",
  },
  noReferencesFound: {
    en: "No references found.",
    ko: "참조를 찾지 못했습니다.",
    ja: "参照が見つかりません。",
    es: "No se encontraron referencias.",
  },
  noDefinitionFound: {
    en: "No definition found.",
    ko: "정의를 찾지 못했습니다.",
    ja: "定義が見つかりません。",
    es: "No se encontró ninguna definición.",
  },
  closeTitle: {
    en: "Close {title}",
    ko: "{title} 닫기",
    ja: "{title}を閉じる",
    es: "Cerrar {title}",
  },
  places: { en: "Places", ko: "위치", ja: "場所", es: "Lugares" },
  askingLanguageServer: {
    en: "Asking the language server",
    ko: "언어 서버에 요청 중",
    ja: "言語サーバーに問い合わせる",
    es: "Preguntando al servidor de lenguaje",
  },
  fileNameLineLine: {
    en: "{fileName}, line {line}",
    ko: "{fileName}, {line}행",
    ja: "{fileName}、ライン{line}",
    es: "{fileName}, línea {line}",
  },
} satisfies Messages;
