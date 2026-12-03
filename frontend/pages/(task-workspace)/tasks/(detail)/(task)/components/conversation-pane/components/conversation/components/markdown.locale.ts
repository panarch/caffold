import type { Messages } from "#app/localization.js";

export const copy = {
  renderingMarkdown: { en: "Rendering Markdown...", ko: "Markdown 표시 중…" },
  languageCodeBlockOrdinal: {
    en: "{language} code block {ordinal}",
    ko: "{language} 코드 블록 {ordinal}",
  },
  value1CodeBlockOrdinal: {
    en: "{language} code block {ordinal}",
    ko: "{language} 코드 블록 {ordinal}",
  },
  markdownTableOrdinal: {
    en: "Markdown table {ordinal}",
    ko: "Markdown 표 {ordinal}",
  },
  plainText: { en: "Plain text", ko: "일반 텍스트" },
} satisfies Messages;
