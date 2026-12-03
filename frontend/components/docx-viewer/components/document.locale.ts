import type { Messages } from "#app/localization.js";

export const copy = {
  embeddedHTMLContentNotShownInPreview: {
    en: "Embedded HTML content is not shown in this preview.",
    ko: "이 미리보기에서는 삽입된 HTML을 표시하지 않습니다.",
    ja: "このプレビューでは埋め込み HTML を表示しません。",
    es: "Esta vista previa omite el contenido HTML integrado.",
    "zh-Hans": "嵌入式HTML内容不会在此预览中显示。",
    "zh-Hant": "嵌入式HTML內容不會在這個預覽中顯示。",
  },
  loadingDocument: {
    en: "Loading document...",
    ko: "문서 불러오는 중…",
    ja: "ドキュメントを読み込み中…",
    es: "Cargando documento…",
    "zh-Hans": "正在加载文件...",
    "zh-Hant": "載入文件...",
  },
  documentCouldNotBeDisplayed: {
    en: "This document could not be displayed.",
    ko: "이 문서를 표시하지 못했습니다.",
    ja: "このドキュメントを表示できませんでした。",
    es: "No se pudo mostrar este documento.",
    "zh-Hans": "无法显示此文档。",
    "zh-Hant": "無法顯示此文件。",
  },
} satisfies Messages;
