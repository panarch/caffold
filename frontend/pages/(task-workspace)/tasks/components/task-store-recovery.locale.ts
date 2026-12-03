import type { Messages } from "#app/localization.js";

export const copy = {
  caffoldPreparingLocalTaskNavigatorBeforeTasksStart: {
    en: "Caffold is preparing the local Task navigator before Tasks start.",
    ko: "작업을 시작하기 전에 로컬 작업 탐색기를 준비하고 있습니다.",
    ja: "Caffold は、タスクが始まる前にローカルタスクナビゲータを準備しています。",
  },
  caffoldCouldNotFinishPreparingLocalTaskNavigator: {
    en: "Caffold could not finish preparing the local Task navigator.",
    ko: "로컬 작업 탐색기를 준비하지 못했습니다.",
    ja: "Caffold はローカルタスクナビゲータの準備を完了できませんでした。",
  },
  finishesAutomaticallyWhenLocalUpgradeSucceeds: {
    en: "This finishes automatically when the local upgrade succeeds.",
    ko: "로컬 업그레이드가 성공하면 자동으로 완료됩니다.",
    ja: "これは、ローカルアップグレードが成功すると自動的に終了します。",
  },
  retryUpgradeExistingTaskDatabaseRemainsUnchangedUntilIt: {
    en: "Retry the upgrade. The existing Task database remains unchanged until it succeeds.",
    ko: "업그레이드를 다시 시도하세요. 성공할 때까지 기존 작업 데이터베이스는 유지됩니다.",
    ja: "アップグレードをもう一度実行してください。既存のタスクデータベースは、成功するまで変更されません。",
  },
  taskSetup: { en: "Task setup", ko: "작업 준비", ja: "タスクの設定" },
  retryTaskSetup: {
    en: "Retry Task setup",
    ko: "작업 준비 다시 시도",
    ja: "タスクセットアップを再試行する",
  },
  preparing: { en: "Preparing…", ko: "준비 중…", ja: "準備中…" },
  taskDataUpgradeFailed: {
    en: "Task data upgrade failed",
    ko: "작업 데이터 업그레이드 실패",
    ja: "タスクデータのアップグレードに失敗しました。",
  },
  preparingTasks: {
    en: "Preparing Tasks…",
    ko: "작업 준비 중…",
    ja: "タスクの準備中…",
  },
} satisfies Messages;
