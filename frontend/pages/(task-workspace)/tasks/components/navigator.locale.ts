import type { Messages } from "#app/localization.js";

export const copy = {
  taskList: { en: "Task list", ko: "작업 목록", ja: "タスク一覧" },
  finishReorderingSections: {
    en: "Finish reordering Sections",
    ko: "섹션 순서 변경 마치기",
    ja: "セクションの再順序を完了する",
  },
  finishReorderingTasks: {
    en: "Finish reordering Tasks",
    ko: "작업 순서 변경 마치기",
    ja: "タスクの並べ替えを完了",
  },
  taskListActions: {
    en: "Task list actions",
    ko: "작업 목록 동작",
    ja: "タスクリストのアクション",
  },
  switchTask: { en: "Switch task", ko: "작업 전환", ja: "タスク切り替え" },
  tasks: { en: "Tasks", ko: "작업", ja: "タスク" },
  newTask: { en: "New Task", ko: "새 작업", ja: "新規タスク" },
  reorderTasks: {
    en: "Reorder Tasks",
    ko: "작업 순서 변경",
    ja: "タスクの再順序付け",
  },
  reorderSections: {
    en: "Reorder Sections",
    ko: "섹션 순서 변경",
    ja: "セクションの再順序付け",
  },
} satisfies Messages;
