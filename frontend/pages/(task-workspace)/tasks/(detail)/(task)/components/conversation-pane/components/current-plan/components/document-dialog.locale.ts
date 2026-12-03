import type { Messages } from "#app/localization.js";

export const copy = {
  document: { en: "Document", ko: "문서", ja: "文書" },
  labelDocument: {
    en: "{label} document",
    ko: "{label} 문서",
    ja: "{label}文書",
  },
  closeDocument: {
    en: "Close document",
    ko: "문서 닫기",
    ja: "ドキュメントを閉じる",
  },
  plan: { en: "Plan", ko: "플랜", ja: "プラン" },
  refreshingDocument: {
    en: "Refreshing document...",
    ko: "문서 새로 고치는 중…",
    ja: "ドキュメントを更新中…",
  },
  loadingDocument: {
    en: "Loading document...",
    ko: "문서 불러오는 중…",
    ja: "ドキュメントを読み込み中…",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行" },
} satisfies Messages;
