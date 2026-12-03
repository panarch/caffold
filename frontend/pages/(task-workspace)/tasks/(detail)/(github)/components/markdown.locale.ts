import type { Messages } from "#app/localization.js";

export const copy = {
  collapseSection: {
    en: "Collapse {section}",
    ko: "{section} 접기",
    ja: "{section}を折りたたむ",
  },
  expandSection: {
    en: "Expand {section}",
    ko: "{section} 펼치기",
    ja: "{section}を展開する",
  },
  unnamedSection: { en: "section", ko: "섹션", ja: "セクション" },
  issueDescription: {
    en: "Issue description",
    ko: "이슈 설명",
    ja: "問題説明",
  },
  codeBlockOrdinal: {
    en: "code block {ordinal}",
    ko: "코드 블록 {ordinal}",
    ja: "コードブロック {ordinal}",
  },
  markdownTableOrdinal: {
    en: "Markdown table {ordinal}",
    ko: "Markdown 표 {ordinal}",
    ja: "Markdown の表 {ordinal}",
  },
} satisfies Messages;
