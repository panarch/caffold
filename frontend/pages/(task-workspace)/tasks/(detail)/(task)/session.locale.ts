import type { Messages } from "#app/localization.js";

export const copy = {
  taskDetailStreamBootstrapTimedOut: {
    en: "Task detail stream bootstrap timed out.",
    ko: "작업 상세 정보 스트림 연결 시간이 초과되었습니다.",
    ja: "タスク詳細ストリームブートストラップタイムアウト。",
    es: "El tiempo de espera de inicio de sesión del flujo de detalles de tareas ha caducado.",
    "zh-Hans": "任务详细流引导超时。",
    "zh-Hant": "任務詳細流引導超時。",
  },
  taskDetailFallbackDidNotReturnReadableTask: {
    en: "Task detail fallback did not return a readable Task.",
    ko: "대체 경로에서 읽을 수 있는 작업을 받지 못했습니다.",
    ja: "タスク詳細のフォールバックが読み取り可能なタスクを返却しなかった。",
    es: "El fallback de detalles de tareas no devolvió una tarea legible.",
    "zh-Hans": "任务详细的备用程序没有返回可读的任务。",
    "zh-Hant": "任務詳細後備未能返回可讀的任務。",
  },
  taskDetailFallbackCouldNotBeApplied: {
    en: "Task detail fallback could not be applied.",
    ko: "작업 상세 정보 대체 경로를 적용하지 못했습니다.",
    ja: "タスクの詳細のフォールバックを適用できませんでした。",
    es: "No se pudo aplicar el fallback de detalles de tareas.",
    "zh-Hans": "任务详细的备用方案无法应用。",
    "zh-Hant": "任務詳細後備無法應用。",
  },
} satisfies Messages;
