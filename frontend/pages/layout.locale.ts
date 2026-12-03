import type { Messages } from "#app/localization.js";

export const copy = {
  workspace: { en: "Workspace", ko: "작업 공간" },
  caffoldUnavailable: {
    en: "Caffold is unavailable",
    ko: "Caffold에 연결할 수 없음",
  },
  retry: { en: "Retry", ko: "다시 시도" },
  connectionIssue: { en: "Connection issue", ko: "연결 문제" },
  noNetworkConnectionWaitingReconnect: {
    en: "No network connection. Waiting to reconnect...",
    ko: "네트워크에 연결되어 있지 않습니다. 다시 연결되기를 기다리는 중…",
  },
  caffoldServerUnavailable: {
    en: "Caffold server unavailable.",
    ko: "Caffold 서버에 연결할 수 없습니다.",
  },
  reconnectingCaffoldServer: {
    en: "Reconnecting to Caffold server...",
    ko: "Caffold 서버에 다시 연결하는 중…",
  },
  requestFailed: { en: "Request failed.", ko: "요청 실패." },
} satisfies Messages;
