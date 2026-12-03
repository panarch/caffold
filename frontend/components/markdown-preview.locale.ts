import type { Messages } from "#app/localization.js";

export const copy = {
  markdownPreview: {
    en: "Markdown preview",
    ko: "Markdown 미리보기",
    ja: "Markdown プレビュー",
    es: "Vista previa de Markdown",
  },
  renderingMarkdown: {
    en: "Rendering Markdown...",
    ko: "Markdown 표시 중…",
    ja: "Markdown を表示中…",
    es: "Renderizando Markdown…",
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
  imageAlt: {
    en: "[Image: {alt}]",
    ko: "[이미지: {alt}]",
    ja: "[画像: {alt}]",
    es: "[Imagen: {alt}]",
  },
  image: { en: "[Image]", ko: "[이미지]", ja: "[画像]", es: "[Imagen]" },
  loadingImage: {
    en: "Loading image...",
    ko: "이미지 불러오는 중…",
    ja: "画像を読み込み中…",
    es: "Cargando imagen…",
  },
} satisfies Messages;
