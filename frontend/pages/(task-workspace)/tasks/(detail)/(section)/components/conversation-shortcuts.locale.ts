import type { Messages } from "#app/localization.js";

export const copy = {
  existingConversations: {
    en: "Existing conversations",
    ko: "기존 대화",
    ja: "既存の会話",
  },
  createTaskHereWithExistingConversationSHistory: {
    en: "Create a Task here with an existing conversation's history.",
    ko: "기존 대화 기록을 이어받는 새 작업을 이 섹션에 만듭니다.",
    ja: "既存の会話の履歴を使用して、ここにタスクを作成します。",
  },
  forkConversation: {
    en: "Fork conversation",
    ko: "대화 복제",
    ja: "会話を複製",
  },
  targetSectionUnavailable: {
    en: "The target Section is unavailable.",
    ko: "대상 섹션을 사용할 수 없습니다.",
    ja: "ターゲットセクションは使用できません。",
  },
  reconnectCaffoldForkConversation: {
    en: "Reconnect to Caffold to fork a conversation.",
    ko: "대화를 복제하려면 Caffold에 다시 연결하세요.",
    ja: "会話を複製するには Caffold に再接続してください。",
  },
  tasksAreTemporarilyUnavailable: {
    en: "Tasks are temporarily unavailable.",
    ko: "일시적으로 작업을 사용할 수 없습니다.",
    ja: "タスクは一時的に利用できません。",
  },
} satisfies Messages;
