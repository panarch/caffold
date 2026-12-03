import type { Messages } from "#app/localization.js";

export const copy = {
  requestFailedWithHTTPStatus: {
    en: "Request failed with HTTP {status}",
    ko: "요청 실패(HTTP {status})",
  },
  taskDetailsAreTemporarilyUnavailable: {
    en: "Task details are temporarily unavailable.",
    ko: "일시적으로 작업 상세 정보를 사용할 수 없습니다.",
  },
} satisfies Messages;
