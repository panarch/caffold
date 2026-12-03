import type { Messages } from "#app/localization.js";

export const copy = {
  newTask: {
    en: "New Task",
    ko: "새 작업",
    ja: "新規タスク",
    es: "Nueva tarea",
    "zh-Hans": "新建任务",
    "zh-Hant": "新增任務",
  },
  taskDataUpgradeFailed: {
    en: "Task data upgrade failed",
    ko: "작업 데이터 업그레이드 실패",
    ja: "タスクデータのアップグレードに失敗しました。",
    es: "La actualización de los datos de la tarea ha fallado",
    "zh-Hans": "任务数据升级失败",
    "zh-Hant": "任務資料升級失敗",
  },
  caffoldCouldNotFinishPreparingTaskStore: {
    en: "Caffold could not finish preparing the Task store.",
    ko: "작업 저장소를 준비하지 못했습니다.",
    ja: "Caffold はタスクストアを準備できませんでした。",
    es: "Caffold no pudo terminar de preparar la tienda de tareas.",
    "zh-Hans": "Caffold无法完成准备任务商店。",
    "zh-Hant": "Caffold無法完成任務商店的準備工作。",
  },
  preparingTasks: {
    en: "Preparing Tasks…",
    ko: "작업 준비 중…",
    ja: "タスクの準備中…",
    es: "Preparando tareas…",
    "zh-Hans": "准备任务...",
    "zh-Hant": "準備任務...",
  },
  caffoldPreparingLocalTaskNavigator: {
    en: "Caffold is preparing the local Task navigator.",
    ko: "로컬 작업 탐색기를 준비하고 있습니다.",
    ja: "Caffold はローカルタスクナビゲータの準備をしています。",
    es: "Caffold está preparando el navegador local de tareas.",
    "zh-Hans": "Caffold正在准备本地任务导航器。",
    "zh-Hant": "Caffold正在準備本地任務導航器。",
  },
} satisfies Messages;
