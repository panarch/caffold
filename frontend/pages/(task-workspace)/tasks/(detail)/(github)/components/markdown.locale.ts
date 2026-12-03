import type { Messages } from "#app/localization.js";

export const copy = {
  collapseSection: { en: "Collapse {section}", ko: "{section} 접기" },
  expandSection: { en: "Expand {section}", ko: "{section} 펼치기" },
  unnamedSection: { en: "section", ko: "섹션" },
  issueDescription: { en: "Issue description", ko: "이슈 설명" },
  codeBlockOrdinal: { en: "code block {ordinal}", ko: "코드 블록 {ordinal}" },
  markdownTableOrdinal: {
    en: "Markdown table {ordinal}",
    ko: "Markdown 표 {ordinal}",
  },
} satisfies Messages;
