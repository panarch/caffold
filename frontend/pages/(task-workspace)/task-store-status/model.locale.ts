import type { Messages } from "#app/localization.js";

export const copy = {
  newTask: {
    en: "New Task",
    ko: "새 작업",
    ja: "新規タスク",
    es: "Nueva tarea",
  },
  taskDataUpgradeFailed: {
    en: "Task data upgrade failed",
    ko: "작업 데이터 업그레이드 실패",
    ja: "タスクデータのアップグレードに失敗しました。",
    es: "La actualización de los datos de la tarea ha fallado",
  },
  caffoldCouldNotFinishPreparingTaskStore: {
    en: "Caffold could not finish preparing the Task store.",
    ko: "작업 저장소를 준비하지 못했습니다.",
    ja: "Caffold はタスクストアを準備できませんでした。",
    es: "Caffold no pudo terminar de preparar la tienda de tareas.",
  },
  preparingTasks: {
    en: "Preparing Tasks…",
    ko: "작업 준비 중…",
    ja: "タスクの準備中…",
    es: "Preparando tareas…",
  },
  caffoldPreparingLocalTaskNavigator: {
    en: "Caffold is preparing the local Task navigator.",
    ko: "로컬 작업 탐색기를 준비하고 있습니다.",
    ja: "Caffold はローカルタスクナビゲータの準備をしています。",
    es: "Caffold está preparando el navegador local de tareas.",
  },
} satisfies Messages;
