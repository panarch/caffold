import type { Messages } from "#app/localization.js";

export const copy = {
  hangulDocumentPreview: {
    en: "Hangul document preview",
    ko: "한글 문서 미리보기",
    ja: "ハングル文書プレビュー",
    es: "Vista previa del documento Hangul",
  },
  loadingHangulDocument: {
    en: "Loading Hangul document...",
    ko: "한글 문서 불러오는 중…",
    ja: "ハングル文書を読み込んでいます…",
    es: "Cargando documento Hangul…",
  },
  hangulDocumentCouldNotBeDisplayed: {
    en: "This Hangul document could not be displayed.",
    ko: "이 한글 문서를 표시하지 못했습니다.",
    ja: "このハングル文書は表示できませんでした。",
    es: "Este documento Hangul no se pudo mostrar.",
  },
  invalidHangulDocumentPageSize: {
    en: "Invalid Hangul document page size",
    ko: "한글 문서의 페이지 크기가 잘못되었습니다",
    ja: "無効なハングル文書ページサイズ",
    es: "Tamaño de página de documento Hangul inválido",
  },
  canvas2DUnavailable: {
    en: "Canvas 2D is unavailable",
    ko: "2D 캔버스를 사용할 수 없습니다",
    ja: "Canvas 2D は使用できません。",
    es: "Canvas 2D no está disponible",
  },
} satisfies Messages;
