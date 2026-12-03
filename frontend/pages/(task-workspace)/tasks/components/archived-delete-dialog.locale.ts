import type { Messages } from "#app/localization.js";

export const copy = {
  permanentlyDeleteArchivedTask: {
    en: "Permanently delete archived task?",
    ko: "보관된 작업을 영구 삭제할까요?",
    ja: "アーカイブ済みのタスクを完全に削除しますか？",
  },
  deletesAgentConversationHistoryAndCaffoldOwnedTaskData: {
    en: "This deletes the agent conversation history and Caffold-owned task data.",
    ko: "에이전트 대화 기록과 Caffold가 관리하는 작업 데이터를 삭제합니다.",
    ja: "エージェントの会話履歴と Caffold が管理するタスクデータを削除します。",
  },
  itCannotBeRestored: {
    en: "It cannot be restored.",
    ko: "복구할 수 없습니다.",
    ja: "削除したデータは復元できません。",
  },
  yourLocalGitBranchWillBeKept: {
    en: "Your local Git branch will be kept.",
    ko: "로컬 Git 브랜치는 유지됩니다.",
    ja: "あなたのローカルGitブランチは保持されます。",
  },
  yourLocalGitBranchesWillBeKept: {
    en: "Your local Git branches will be kept.",
    ko: "로컬 Git 브랜치는 유지됩니다.",
    ja: "あなたのローカルGitブランチは保持されます。",
  },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル" },
  deletePermanently: {
    en: "Delete permanently",
    ko: "영구 삭제",
    ja: "完全に削除",
  },
  deleteOne: {
    en: "Permanently delete {count} loaded archived task?",
    ko: "불러온 보관 작업 {count}개를 영구 삭제할까요?",
    ja: "読み込み済みのアーカイブ済みタスク {count} 件を完全に削除しますか？",
  },
  deleteMany: {
    en: "Permanently delete {count} loaded archived tasks?",
    ko: "불러온 보관 작업 {count}개를 영구 삭제할까요?",
    ja: "読み込み済みのアーカイブ済みタスク {count} 件を完全に削除しますか？",
  },
} satisfies Messages;
