import type { Messages } from "#app/localization.js";

export const copy = {
  planUpdatesPaused: {
    en: "Plan updates paused",
    ko: "플랜 업데이트 일시 중지",
    ja: "プランの更新を停止しました。",
    es: "Actualizaciones del plan pausadas",
  },
  couldnTLoadPlan: {
    en: "Couldn't load plan",
    ko: "플랜을 불러오지 못했습니다",
    ja: "プランを読み込めませんでした",
    es: "No se pudo cargar el plan",
  },
  planFiles: {
    en: "Plan files",
    ko: "플랜 파일",
    ja: "プランファイル",
    es: "Archivos de planes",
  },
  currentPlanResponseHasInvalidStatus: {
    en: "Current plan response has an invalid status.",
    ko: "현재 플랜 응답의 상태가 잘못되었습니다.",
    ja: "現在のプラン応答のステータスが無効です。",
    es: "La respuesta del plan actual tiene un estado inválido.",
  },
  currentPlanResponseHasNoWatchPath: {
    en: "Current plan response has no watch path.",
    ko: "현재 플랜 응답에 감시 경로가 없습니다.",
    ja: "現在のプラン応答には監視パスがありません。",
    es: "La respuesta del plan actual no tiene un camino de supervisión.",
  },
  currentPlanResponseHasInvalidProblems: {
    en: "Current plan response has invalid problems.",
    ko: "현재 플랜 응답의 문제 목록이 잘못되었습니다.",
    ja: "現在のプランの対応には無効な問題があります。",
    es: "La respuesta del plan actual tiene problemas inválidos.",
  },
  currentPlanResponseHasInvalidProgressOrDocuments: {
    en: "Current plan response has invalid progress or documents.",
    ko: "현재 플랜 응답의 진행 상황 또는 문서가 잘못되었습니다.",
    ja: "現在のプランの対応には、無効な進捗状況またはドキュメントが含まれています。",
    es: "La respuesta del plan actual tiene un progreso o documentos inválidos.",
  },
  currentPlan: {
    en: "Current plan",
    ko: "현재 플랜",
    ja: "現在の計画",
    es: "Plan actual",
  },
} satisfies Messages;
