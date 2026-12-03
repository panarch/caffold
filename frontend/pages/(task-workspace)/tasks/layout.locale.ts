import type { Messages } from "#app/localization.js";

export const copy = {
  tasks: { en: "Tasks", ko: "작업" },
  taskContent: { en: "Task content", ko: "작업 내용" },
  createdTaskCouldNotTakeOwnershipPrompt: {
    en: "The created Task could not take ownership of its prompt.",
    ko: "생성된 작업에 프롬프트를 연결하지 못했습니다.",
  },
} satisfies Messages;
