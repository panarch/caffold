import type { Messages } from "#app/localization.js";

export const copy = {
  embeddedHTMLContentNotShownInPreview: {
    en: "Embedded HTML content is not shown in this preview.",
    ko: "이 미리보기에서는 삽입된 HTML을 표시하지 않습니다.",
    ja: "このプレビューでは埋め込み HTML を表示しません。",
    es: "Esta vista previa omite el contenido HTML integrado.",
  },
  loadingDocument: {
    en: "Loading document...",
    ko: "문서 불러오는 중…",
    ja: "ドキュメントを読み込み中…",
    es: "Cargando documento…",
  },
  documentCouldNotBeDisplayed: {
    en: "This document could not be displayed.",
    ko: "이 문서를 표시하지 못했습니다.",
    ja: "このドキュメントを表示できませんでした。",
    es: "No se pudo mostrar este documento.",
  },
} satisfies Messages;
