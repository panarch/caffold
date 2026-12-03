import type { Messages } from "#app/localization.js";

export const copy = {
  pagination: {
    en: "Pagination",
    ko: "페이지 탐색",
    ja: "ページ移動",
    es: "Paginación",
  },
  firstPage: {
    en: "First page",
    ko: "첫 페이지",
    ja: "最初のページ",
    es: "Página inicial",
  },
  previousPage: {
    en: "Previous page",
    ko: "이전 페이지",
    ja: "前のページ",
    es: "Página anterior",
  },
  pagePageTotalPages: {
    en: "Page {page} of {totalPages}",
    ko: "{totalPages}페이지 중 {page}페이지",
    ja: "{totalPages} ページ中 {page} ページ",
    es: "Página {page} de {totalPages}",
  },
  nextPage: {
    en: "Next page",
    ko: "다음 페이지",
    ja: "次のページ",
    es: "Página siguiente",
  },
  lastPage: {
    en: "Last page",
    ko: "마지막 페이지",
    ja: "最後のページ",
    es: "Última página",
  },
} satisfies Messages;
