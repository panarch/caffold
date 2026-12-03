import type { Messages } from "#app/localization.js";

export const copy = {
  openPlanTitle: {
    en: "Open plan: {title}",
    ko: "플랜 열기: {title}",
    ja: "プラン「{title}」を開く",
    es: "Abrir plan: {title}",
  },
  openPlan: {
    en: "Open plan",
    ko: "플랜 열기",
    ja: "オープンプラン",
    es: "Plano abierto",
  },
  openChecklist: {
    en: "Open checklist",
    ko: "체크리스트 열기",
    ja: "チェックリストを開く",
    es: "Lista de verificación abierta",
  },
  openChecklistNoItems: {
    en: "Open checklist: no items",
    ko: "체크리스트 열기: 항목 없음",
    ja: "チェックリストを開く：項目なし",
    es: "Lista de verificación abierta: no hay elementos",
  },
  openChecklistCompletedTotalComplete: {
    en: "Open checklist: {completed} of {total} complete",
    ko: "체크리스트 열기: {total}개 중 {completed}개 완료",
    ja: "開いたチェックリスト：{total}の{completed}が完了しました。",
    es: "Lista de verificación abierta: {completed} de {total} completa",
  },
  planStatusLabel: {
    en: "Plan status: {label}",
    ko: "플랜 상태: {label}",
    ja: "プランステータス：{label}",
    es: "Estado del plan: {label}",
  },
  refreshing: {
    en: "Refreshing...",
    ko: "새로 고치는 중…",
    ja: "更新する…",
    es: "Refrescante…",
  },
  refresh: { en: "Refresh", ko: "새로고침", ja: "更新", es: "Actualizar" },
  currentPlan: {
    en: "Current plan",
    ko: "현재 플랜",
    ja: "現在の計画",
    es: "Plan actual",
  },
  planStatus: {
    en: "Plan status",
    ko: "플랜 상태",
    ja: "プランのステータス",
    es: "Estado del plan",
  },
  plan: { en: "Plan", ko: "플랜", ja: "プラン", es: "Plan" },
  checklist: {
    en: "Checklist",
    ko: "체크리스트",
    ja: "チェックリスト",
    es: "Lista de control",
  },
  noChecklistItems: {
    en: "No checklist items",
    ko: "체크리스트 항목 없음",
    ja: "チェックリスト項目なし",
    es: "Sin elementos de lista de verificación",
  },
} satisfies Messages;
