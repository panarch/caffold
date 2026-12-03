import type { Messages } from "#app/localization.js";

export const copy = {
  closeTaskSwitcher: { en: "Close task switcher", ko: "작업 전환기 닫기" },
  switchTask: { en: "Switch task", ko: "작업 전환" },
  recentTasks: { en: "Recent tasks", ko: "최근 작업" },
  noActiveTasks: { en: "No active tasks.", ko: "활성 작업이 없습니다." },
  activeTasksHaveNotLoaded: {
    en: "Active tasks have not loaded.",
    ko: "활성 작업을 불러오지 못했습니다.",
  },
  openTaskTitleInSectionName: {
    en: "Open task: {title} in {sectionName}",
    ko: "{sectionName}의 작업 열기: {title}",
  },
  openTaskTitle: { en: "Open task: {title}", ko: "작업 열기: {title}" },
  completedNotViewed: { en: "Completed - not viewed", ko: "완료 · 읽지 않음" },
} satisfies Messages;
