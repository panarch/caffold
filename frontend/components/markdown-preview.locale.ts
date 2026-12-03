import type { Messages } from "#app/localization.js";

export const copy = {
  markdownPreview: { en: "Markdown preview", ko: "Markdown 미리보기" },
  renderingMarkdown: { en: "Rendering Markdown...", ko: "Markdown 표시 중…" },
  codeBlockOrdinal: { en: "code block {ordinal}", ko: "코드 블록 {ordinal}" },
  markdownTableOrdinal: {
    en: "Markdown table {ordinal}",
    ko: "Markdown 표 {ordinal}",
  },
  imageAlt: { en: "[Image: {alt}]", ko: "[이미지: {alt}]" },
  image: { en: "[Image]", ko: "[이미지]" },
  loadingImage: { en: "Loading image...", ko: "이미지 불러오는 중…" },
} satisfies Messages;
