import type { Messages } from "#app/localization.js";

export const copy = {
  requestFailedWithHTTPStatus: {
    en: "Request failed with HTTP {status}",
    ko: "요청 실패(HTTP {status})",
    ja: "HTTP {status}でリクエストが失敗しました。",
    es: "La solicitud falló con HTTP {status}",
    "zh-Hans": "HTTP {status}请求失败",
    "zh-Hant": "HTTP {status}請求失敗",
  },
  taskDetailsAreTemporarilyUnavailable: {
    en: "Task details are temporarily unavailable.",
    ko: "일시적으로 작업 상세 정보를 사용할 수 없습니다.",
    ja: "タスクの詳細情報は一時的に利用できません。",
    es: "Los detalles de la tarea no están disponibles temporalmente.",
    "zh-Hans": "任务的详细信息暂时不可用。",
    "zh-Hant": "任務的詳細資訊暫時不可用。",
  },
} satisfies Messages;
