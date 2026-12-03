import type { Messages } from "#app/localization.js";

export const copy = {
  caffoldPreparingLocalTaskNavigatorBeforeTasksStart: {
    en: "Caffold is preparing the local Task navigator before Tasks start.",
    ko: "작업을 시작하기 전에 로컬 작업 탐색기를 준비하고 있습니다.",
    ja: "Caffold は、タスクが始まる前にローカルタスクナビゲータを準備しています。",
    es: "Caffold está preparando el navegador local de tareas antes de que comiencen las tareas.",
  },
  caffoldCouldNotFinishPreparingLocalTaskNavigator: {
    en: "Caffold could not finish preparing the local Task navigator.",
    ko: "로컬 작업 탐색기를 준비하지 못했습니다.",
    ja: "Caffold はローカルタスクナビゲータの準備を完了できませんでした。",
    es: "Caffold no pudo terminar de preparar el navegador de tareas locales.",
  },
  finishesAutomaticallyWhenLocalUpgradeSucceeds: {
    en: "This finishes automatically when the local upgrade succeeds.",
    ko: "로컬 업그레이드가 성공하면 자동으로 완료됩니다.",
    ja: "これは、ローカルアップグレードが成功すると自動的に終了します。",
    es: "Esto termina automáticamente cuando la actualización local tiene éxito.",
  },
  retryUpgradeExistingTaskDatabaseRemainsUnchangedUntilIt: {
    en: "Retry the upgrade. The existing Task database remains unchanged until it succeeds.",
    ko: "업그레이드를 다시 시도하세요. 성공할 때까지 기존 작업 데이터베이스는 유지됩니다.",
    ja: "アップグレードをもう一度実行してください。既存のタスクデータベースは、成功するまで変更されません。",
    es: "Intente actualizar de nuevo. La base de datos de tareas existente permanece sin cambios hasta que tenga éxito.",
  },
  taskSetup: {
    en: "Task setup",
    ko: "작업 준비",
    ja: "タスクの設定",
    es: "Configuración de tareas",
  },
  retryTaskSetup: {
    en: "Retry Task setup",
    ko: "작업 준비 다시 시도",
    ja: "タスクセットアップを再試行する",
    es: "Intentar de nuevo la configuración de la tarea",
  },
  preparing: {
    en: "Preparing…",
    ko: "준비 중…",
    ja: "準備中…",
    es: "Preparando…",
  },
  taskDataUpgradeFailed: {
    en: "Task data upgrade failed",
    ko: "작업 데이터 업그레이드 실패",
    ja: "タスクデータのアップグレードに失敗しました。",
    es: "La actualización de los datos de la tarea ha fallado",
  },
  preparingTasks: {
    en: "Preparing Tasks…",
    ko: "작업 준비 중…",
    ja: "タスクの準備中…",
    es: "Preparando tareas…",
  },
} satisfies Messages;
