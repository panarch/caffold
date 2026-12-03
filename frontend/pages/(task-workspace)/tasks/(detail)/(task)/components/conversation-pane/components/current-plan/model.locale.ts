import type { Messages } from "#app/localization.js";

export const copy = {
  planUpdatesPaused: {
    en: "Plan updates paused",
    ko: "플랜 업데이트 일시 중지",
  },
  couldnTLoadPlan: {
    en: "Couldn't load plan",
    ko: "플랜을 불러오지 못했습니다",
  },
  planFiles: { en: "Plan files", ko: "플랜 파일" },
  currentPlanResponseHasInvalidStatus: {
    en: "Current plan response has an invalid status.",
    ko: "현재 플랜 응답의 상태가 잘못되었습니다.",
  },
  currentPlanResponseHasNoWatchPath: {
    en: "Current plan response has no watch path.",
    ko: "현재 플랜 응답에 감시 경로가 없습니다.",
  },
  currentPlanResponseHasInvalidProblems: {
    en: "Current plan response has invalid problems.",
    ko: "현재 플랜 응답의 문제 목록이 잘못되었습니다.",
  },
  currentPlanResponseHasInvalidProgressOrDocuments: {
    en: "Current plan response has invalid progress or documents.",
    ko: "현재 플랜 응답의 진행 상황 또는 문서가 잘못되었습니다.",
  },
  currentPlan: { en: "Current plan", ko: "현재 플랜" },
} satisfies Messages;
