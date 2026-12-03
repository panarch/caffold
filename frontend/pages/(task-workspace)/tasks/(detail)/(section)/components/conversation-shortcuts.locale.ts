import type { Messages } from "#app/localization.js";

export const copy = {
  existingConversations: { en: "Existing conversations", ko: "기존 대화" },
  createTaskHereWithExistingConversationSHistory: {
    en: "Create a Task here with an existing conversation's history.",
    ko: "기존 대화 기록을 이어받는 새 작업을 이 섹션에 만듭니다.",
  },
  forkConversation: { en: "Fork conversation", ko: "대화 복제" },
  targetSectionUnavailable: {
    en: "The target Section is unavailable.",
    ko: "대상 섹션을 사용할 수 없습니다.",
  },
  reconnectCaffoldForkConversation: {
    en: "Reconnect to Caffold to fork a conversation.",
    ko: "대화를 복제하려면 Caffold에 다시 연결하세요.",
  },
  tasksAreTemporarilyUnavailable: {
    en: "Tasks are temporarily unavailable.",
    ko: "일시적으로 작업을 사용할 수 없습니다.",
  },
} satisfies Messages;
