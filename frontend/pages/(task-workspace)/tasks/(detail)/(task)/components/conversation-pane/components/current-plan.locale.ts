import type { Messages } from "#app/localization.js";

export const copy = {
  openPlanTitle: { en: "Open plan: {title}", ko: "플랜 열기: {title}" },
  openPlan: { en: "Open plan", ko: "플랜 열기" },
  openChecklist: { en: "Open checklist", ko: "체크리스트 열기" },
  openChecklistNoItems: {
    en: "Open checklist: no items",
    ko: "체크리스트 열기: 항목 없음",
  },
  openChecklistCompletedTotalComplete: {
    en: "Open checklist: {completed} of {total} complete",
    ko: "체크리스트 열기: {total}개 중 {completed}개 완료",
  },
  planStatusLabel: { en: "Plan status: {label}", ko: "플랜 상태: {label}" },
  refreshing: { en: "Refreshing...", ko: "새로 고치는 중…" },
  refresh: { en: "Refresh", ko: "새로고침" },
  currentPlan: { en: "Current plan", ko: "현재 플랜" },
  planStatus: { en: "Plan status", ko: "플랜 상태" },
  plan: { en: "Plan", ko: "플랜" },
  checklist: { en: "Checklist", ko: "체크리스트" },
  noChecklistItems: { en: "No checklist items", ko: "체크리스트 항목 없음" },
} satisfies Messages;
