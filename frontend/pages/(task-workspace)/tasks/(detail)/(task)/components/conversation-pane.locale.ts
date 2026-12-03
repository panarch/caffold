import type { Messages } from "#app/localization.js";

export const copy = {
  taskConversation: { en: "Task conversation", ko: "작업 대화" },
  promptBelongsTaskThatNoLongerSelected: {
    en: "This prompt belongs to a task that is no longer selected.",
    ko: "이 프롬프트는 현재 선택되지 않은 작업의 것입니다.",
  },
} satisfies Messages;
