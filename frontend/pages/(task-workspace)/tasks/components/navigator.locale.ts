import type { Messages } from "#app/localization.js";

export const copy = {
  taskList: { en: "Task list", ko: "작업 목록" },
  finishReorderingSections: {
    en: "Finish reordering Sections",
    ko: "섹션 순서 변경 마치기",
  },
  finishReorderingTasks: {
    en: "Finish reordering Tasks",
    ko: "작업 순서 변경 마치기",
  },
  taskListActions: { en: "Task list actions", ko: "작업 목록 동작" },
  switchTask: { en: "Switch task", ko: "작업 전환" },
  tasks: { en: "Tasks", ko: "작업" },
  newTask: { en: "New Task", ko: "새 작업" },
  reorderTasks: { en: "Reorder Tasks", ko: "작업 순서 변경" },
  reorderSections: { en: "Reorder Sections", ko: "섹션 순서 변경" },
} satisfies Messages;
