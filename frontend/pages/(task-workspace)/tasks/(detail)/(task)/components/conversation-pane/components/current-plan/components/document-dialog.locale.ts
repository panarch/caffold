import type { Messages } from "#app/localization.js";

export const copy = {
  document: { en: "Document", ko: "문서", ja: "文書", es: "Documento" },
  labelDocument: {
    en: "{label} document",
    ko: "{label} 문서",
    ja: "{label}文書",
    es: "Documento {label}",
  },
  closeDocument: {
    en: "Close document",
    ko: "문서 닫기",
    ja: "ドキュメントを閉じる",
    es: "Cerrar documento",
  },
  plan: { en: "Plan", ko: "플랜", ja: "プラン", es: "Plan" },
  refreshingDocument: {
    en: "Refreshing document...",
    ko: "문서 새로 고치는 중…",
    ja: "ドキュメントを更新中…",
    es: "Documento refrescante…",
  },
  loadingDocument: {
    en: "Loading document...",
    ko: "문서 불러오는 중…",
    ja: "ドキュメントを読み込み中…",
    es: "Cargando documento…",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行", es: "Reintentar" },
} satisfies Messages;
