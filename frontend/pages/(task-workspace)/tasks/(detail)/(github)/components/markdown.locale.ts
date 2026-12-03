import type { Messages } from "#app/localization.js";

export const copy = {
  collapseSection: {
    en: "Collapse {section}",
    ko: "{section} 접기",
    ja: "{section}を折りたたむ",
    es: "Colapsar {section}",
  },
  expandSection: {
    en: "Expand {section}",
    ko: "{section} 펼치기",
    ja: "{section}を展開する",
    es: "Expandir {section}",
  },
  unnamedSection: {
    en: "section",
    ko: "섹션",
    ja: "セクション",
    es: "sección",
  },
  issueDescription: {
    en: "Issue description",
    ko: "이슈 설명",
    ja: "問題説明",
    es: "Descripción del problema",
  },
  codeBlockOrdinal: {
    en: "code block {ordinal}",
    ko: "코드 블록 {ordinal}",
    ja: "コードブロック {ordinal}",
    es: "bloque de código {ordinal}",
  },
  markdownTableOrdinal: {
    en: "Markdown table {ordinal}",
    ko: "Markdown 표 {ordinal}",
    ja: "Markdown の表 {ordinal}",
    es: "Tabla de Markdown {ordinal}",
  },
} satisfies Messages;
