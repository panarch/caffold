import type { Messages } from "#app/localization.js";

export const copy = {
  taskDetailStreamBootstrapTimedOut: {
    en: "Task detail stream bootstrap timed out.",
    ko: "작업 상세 정보 스트림 연결 시간이 초과되었습니다.",
  },
  taskDetailFallbackDidNotReturnReadableTask: {
    en: "Task detail fallback did not return a readable Task.",
    ko: "대체 경로에서 읽을 수 있는 작업을 받지 못했습니다.",
  },
  taskDetailFallbackCouldNotBeApplied: {
    en: "Task detail fallback could not be applied.",
    ko: "작업 상세 정보 대체 경로를 적용하지 못했습니다.",
  },
} satisfies Messages;
