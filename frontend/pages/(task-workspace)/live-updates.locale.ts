import type { Messages } from "#app/localization.js";

export const copy = {
  taskDetailLiveUpdatesRequireThreadID: {
    en: "Task Detail live updates require a thread ID.",
    ko: "작업 상세 정보 실시간 업데이트에는 스레드 ID가 필요합니다.",
    ja: "タスク詳細のリアルタイム更新にはスレッド ID が必要です。",
    es: "Las actualizaciones en tiempo real de la tarea requieren un ID de hilo.",
    "zh-Hans": "任务详细实时更新需要一个线程ID。",
    "zh-Hant": "任務詳細實時更新需要一個執行緒ID。",
  },
  liveUpdatesAreUnavailable: {
    en: "Live updates are unavailable.",
    ko: "실시간 업데이트를 사용할 수 없습니다.",
    ja: "リアルタイム更新を利用できません。",
    es: "Las actualizaciones en tiempo real no están disponibles.",
    "zh-Hans": "无法提供实时更新。",
    "zh-Hant": "無法提供實時更新。",
  },
  liveGatewayDidNotIdentifyItsConnection: {
    en: "Live gateway did not identify its connection.",
    ko: "실시간 게이트웨이에서 연결 ID를 받지 못했습니다.",
    ja: "ライブゲートウェイは接続を識別できませんでした。",
    es: "El portal en vivo no identificó su conexión.",
    "zh-Hans": "实时网关没有识别其连接。",
    "zh-Hant": "實時閘道器未識別其連線。",
  },
  channelUnavailable: {
    en: "{channel} live updates are unavailable.",
    ko: "{channel} 실시간 업데이트를 사용할 수 없습니다.",
    ja: "{channel}のライブアップデートは利用できません。",
    es: "Las actualizaciones en tiempo real de {channel} no están disponibles.",
    "zh-Hans": "{channel}的实时更新不可用。",
    "zh-Hant": "{channel}的實時更新不可用。",
  },
} satisfies Messages;
