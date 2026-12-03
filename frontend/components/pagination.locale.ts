import type { Messages } from "#app/localization.js";

export const copy = {
  pagination: {
    en: "Pagination",
    ko: "페이지 탐색",
    ja: "ページ移動",
    es: "Paginación",
    "zh-Hans": "标页码",
    "zh-Hant": "頁碼",
  },
  firstPage: {
    en: "First page",
    ko: "첫 페이지",
    ja: "最初のページ",
    es: "Página inicial",
    "zh-Hans": "第一页",
    "zh-Hant": "第一頁",
  },
  previousPage: {
    en: "Previous page",
    ko: "이전 페이지",
    ja: "前のページ",
    es: "Página anterior",
    "zh-Hans": "上一页",
    "zh-Hant": "上一頁",
  },
  pagePageTotalPages: {
    en: "Page {page} of {totalPages}",
    ko: "{totalPages}페이지 중 {page}페이지",
    ja: "{totalPages} ページ中 {page} ページ",
    es: "Página {page} de {totalPages}",
    "zh-Hans": "{totalPages}的{page}页",
    "zh-Hant": "{totalPages}的{page}頁面",
  },
  nextPage: {
    en: "Next page",
    ko: "다음 페이지",
    ja: "次のページ",
    es: "Página siguiente",
    "zh-Hans": "下一页",
    "zh-Hant": "下一頁",
  },
  lastPage: {
    en: "Last page",
    ko: "마지막 페이지",
    ja: "最後のページ",
    es: "Última página",
    "zh-Hans": "最后一页",
    "zh-Hant": "最後一頁",
  },
} satisfies Messages;
