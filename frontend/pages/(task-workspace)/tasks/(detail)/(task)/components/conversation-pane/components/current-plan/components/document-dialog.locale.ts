import type { Messages } from "#app/localization.js";

export const copy = {
  document: { en: "Document", ko: "문서" },
  labelDocument: { en: "{label} document", ko: "{label} 문서" },
  closeDocument: { en: "Close document", ko: "문서 닫기" },
  plan: { en: "Plan", ko: "플랜" },
  refreshingDocument: {
    en: "Refreshing document...",
    ko: "문서 새로 고치는 중…",
  },
  loadingDocument: { en: "Loading document...", ko: "문서 불러오는 중…" },
  retry: { en: "Retry", ko: "다시 시도" },
} satisfies Messages;
