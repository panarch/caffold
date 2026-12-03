import type { Messages } from "#app/localization.js";

export const copy = {
  newTask: { en: "New Task", ko: "새 작업" },
  taskDataUpgradeFailed: {
    en: "Task data upgrade failed",
    ko: "작업 데이터 업그레이드 실패",
  },
  caffoldCouldNotFinishPreparingTaskStore: {
    en: "Caffold could not finish preparing the Task store.",
    ko: "작업 저장소를 준비하지 못했습니다.",
  },
  preparingTasks: { en: "Preparing Tasks…", ko: "작업 준비 중…" },
  caffoldPreparingLocalTaskNavigator: {
    en: "Caffold is preparing the local Task navigator.",
    ko: "로컬 작업 탐색기를 준비하고 있습니다.",
  },
} satisfies Messages;
