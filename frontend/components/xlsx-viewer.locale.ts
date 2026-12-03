import type { Messages } from "#app/localization.js";

export const copy = {
  excelPreview: {
    en: "Excel preview",
    ko: "Excel 미리보기",
    ja: "Excel プレビュー",
    es: "Vista previa de Excel",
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
  nameSheets: {
    en: "{name} sheets",
    ko: "{name} 시트",
    ja: "{name}シート",
    es: "Hojas {name}",
  },
  workbookHasNoVisibleSheet: {
    en: "the workbook has no visible sheet",
    ko: "표시할 수 있는 시트가 없습니다",
    ja: "表示できるシートがありません",
    es: "El libro no tiene ninguna hoja visible",
  },
} satisfies Messages;
