import type { Messages } from "#app/localization.js";

export const copy = {
  tasks: { en: "Tasks", ko: "작업", ja: "タスク" },
  taskContent: { en: "Task content", ko: "작업 내용", ja: "タスク内容" },
  createdTaskCouldNotTakeOwnershipPrompt: {
    en: "The created Task could not take ownership of its prompt.",
    ko: "생성된 작업에 프롬프트를 연결하지 못했습니다.",
    ja: "作成されたタスクは、そのプロンプトの所有権を取得することができませんでした。",
  },
} satisfies Messages;
