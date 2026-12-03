import type { Messages } from "#app/localization.js";

export const copy = {
  taskDetailLiveUpdatesRequireThreadID: {
    en: "Task Detail live updates require a thread ID.",
    ko: "작업 상세 정보 실시간 업데이트에는 스레드 ID가 필요합니다.",
    ja: "タスク詳細のリアルタイム更新にはスレッド ID が必要です。",
    es: "Las actualizaciones en tiempo real de la tarea requieren un ID de hilo.",
  },
  liveUpdatesAreUnavailable: {
    en: "Live updates are unavailable.",
    ko: "실시간 업데이트를 사용할 수 없습니다.",
    ja: "リアルタイム更新を利用できません。",
    es: "Las actualizaciones en tiempo real no están disponibles.",
  },
  liveGatewayDidNotIdentifyItsConnection: {
    en: "Live gateway did not identify its connection.",
    ko: "실시간 게이트웨이에서 연결 ID를 받지 못했습니다.",
    ja: "ライブゲートウェイは接続を識別できませんでした。",
    es: "El portal en vivo no identificó su conexión.",
  },
  channelUnavailable: {
    en: "{channel} live updates are unavailable.",
    ko: "{channel} 실시간 업데이트를 사용할 수 없습니다.",
    ja: "{channel}のライブアップデートは利用できません。",
    es: "Las actualizaciones en tiempo real de {channel} no están disponibles.",
  },
} satisfies Messages;
