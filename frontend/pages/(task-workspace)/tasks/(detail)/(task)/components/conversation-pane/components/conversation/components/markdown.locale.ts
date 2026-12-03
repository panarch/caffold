import type { Messages } from "#app/localization.js";

export const copy = {
  renderingMarkdown: {
    en: "Rendering Markdown...",
    ko: "Markdown 표시 중…",
    ja: "Markdown を表示中…",
    es: "Renderizando Markdown…",
  },
  languageCodeBlockOrdinal: {
    en: "{language} code block {ordinal}",
    ko: "{language} 코드 블록 {ordinal}",
    ja: "{language}コードブロック{ordinal}",
    es: "Bloque de código {language} {ordinal}",
  },
  value1CodeBlockOrdinal: {
    en: "{language} code block {ordinal}",
    ko: "{language} 코드 블록 {ordinal}",
    ja: "{language}コードブロック{ordinal}",
    es: "Bloque de código {language} {ordinal}",
  },
  markdownTableOrdinal: {
    en: "Markdown table {ordinal}",
    ko: "Markdown 표 {ordinal}",
    ja: "Markdown の表 {ordinal}",
    es: "Tabla de Markdown {ordinal}",
  },
  plainText: {
    en: "Plain text",
    ko: "일반 텍스트",
    ja: "プレーンテキスト",
    es: "Texto sin formato",
  },
} satisfies Messages;
