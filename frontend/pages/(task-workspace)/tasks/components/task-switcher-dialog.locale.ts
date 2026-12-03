import type { Messages } from "#app/localization.js";

export const copy = {
  closeTaskSwitcher: {
    en: "Close task switcher",
    ko: "작업 전환기 닫기",
    ja: "タスクスワイチャーを閉じる",
  },
  switchTask: { en: "Switch task", ko: "작업 전환", ja: "タスク切り替え" },
  recentTasks: { en: "Recent tasks", ko: "최근 작업", ja: "最近のタスク" },
  noActiveTasks: {
    en: "No active tasks.",
    ko: "활성 작업이 없습니다.",
    ja: "アクティブなタスクはありません。",
  },
  activeTasksHaveNotLoaded: {
    en: "Active tasks have not loaded.",
    ko: "활성 작업을 불러오지 못했습니다.",
    ja: "アクティブなタスクが読み込まれていません。",
  },
  openTaskTitleInSectionName: {
    en: "Open task: {title} in {sectionName}",
    ko: "{sectionName}의 작업 열기: {title}",
    ja: "未完了タスク：{sectionName}内の{title}",
  },
  openTaskTitle: {
    en: "Open task: {title}",
    ko: "작업 열기: {title}",
    ja: "タスク「{title}」を開く",
  },
  completedNotViewed: {
    en: "Completed - not viewed",
    ko: "완료 · 읽지 않음",
    ja: "完了 - 未視聴",
  },
} satisfies Messages;
