import type { Messages } from "#app/localization.js";

export const copy = {
  markdownPreview: {
    en: "Markdown preview",
    ko: "Markdown 미리보기",
    ja: "Markdown プレビュー",
  },
  renderingMarkdown: {
    en: "Rendering Markdown...",
    ko: "Markdown 표시 중…",
    ja: "Markdown を表示中…",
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
  imageAlt: {
    en: "[Image: {alt}]",
    ko: "[이미지: {alt}]",
    ja: "[画像: {alt}]",
  },
  image: { en: "[Image]", ko: "[이미지]", ja: "[画像]" },
  loadingImage: {
    en: "Loading image...",
    ko: "이미지 불러오는 중…",
    ja: "画像を読み込み中…",
  },
} satisfies Messages;
