import type { Messages } from "#app/localization.js";

export const copy = {
  workspace: {
    en: "Workspace",
    ko: "작업 공간",
    ja: "ワークスペース",
    es: "Espacio de trabajo",
  },
  caffoldUnavailable: {
    en: "Caffold is unavailable",
    ko: "Caffold에 연결할 수 없음",
    ja: "Caffoldは利用できません",
    es: "Caffold no está disponible",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行", es: "Reintentar" },
  connectionIssue: {
    en: "Connection issue",
    ko: "연결 문제",
    ja: "接続の問題",
    es: "Problema de conexión",
  },
  noNetworkConnectionWaitingReconnect: {
    en: "No network connection. Waiting to reconnect...",
    ko: "네트워크에 연결되어 있지 않습니다. 다시 연결되기를 기다리는 중…",
    ja: "ネットワーク接続がありません。再接続を待っています…",
    es: "Sin conexión a la red. Esperando volver a conectarse…",
  },
  caffoldServerUnavailable: {
    en: "Caffold server unavailable.",
    ko: "Caffold 서버에 연결할 수 없습니다.",
    ja: "Caffoldサーバーが利用できません。",
    es: "Servidor Caffold no disponible.",
  },
  reconnectingCaffoldServer: {
    en: "Reconnecting to Caffold server...",
    ko: "Caffold 서버에 다시 연결하는 중…",
    ja: "Caffoldサーバーに再接続中…",
    es: "Reconectando con el servidor Caffold…",
  },
  requestFailed: {
    en: "Request failed.",
    ko: "요청 실패.",
    ja: "リクエストに失敗しました。",
    es: "Solicitud fallida.",
  },
} satisfies Messages;
