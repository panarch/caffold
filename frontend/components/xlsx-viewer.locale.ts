import type { Messages } from "#app/localization.js";

export const copy = {
  excelPreview: {
    en: "Excel preview",
    ko: "Excel 미리보기",
    ja: "Excel プレビュー",
    es: "Vista previa de Excel",
    "zh-Hans": "Excel预览",
    "zh-Hant": "Excel預覽",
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
  nameSheets: {
    en: "{name} sheets",
    ko: "{name} 시트",
    ja: "{name}シート",
    es: "Hojas {name}",
    "zh-Hans": "{name}表格",
    "zh-Hant": "{name} 單張",
  },
  workbookHasNoVisibleSheet: {
    en: "the workbook has no visible sheet",
    ko: "표시할 수 있는 시트가 없습니다",
    ja: "表示できるシートがありません",
    es: "El libro no tiene ninguna hoja visible",
    "zh-Hans": "工作簿没有可见的表格",
    "zh-Hant": "工作簿中沒有可見的表單",
  },
} satisfies Messages;
