import type { Messages } from "#app/localization.js";

export const copy = {
  permanentlyDeleteArchivedTask: {
    en: "Permanently delete archived task?",
    ko: "보관된 작업을 영구 삭제할까요?",
  },
  deletesAgentConversationHistoryAndCaffoldOwnedTaskData: {
    en: "This deletes the agent conversation history and Caffold-owned task data.",
    ko: "에이전트 대화 기록과 Caffold가 관리하는 작업 데이터를 삭제합니다.",
  },
  itCannotBeRestored: {
    en: "It cannot be restored.",
    ko: "복구할 수 없습니다.",
  },
  yourLocalGitBranchWillBeKept: {
    en: "Your local Git branch will be kept.",
    ko: "로컬 Git 브랜치는 유지됩니다.",
  },
  yourLocalGitBranchesWillBeKept: {
    en: "Your local Git branches will be kept.",
    ko: "로컬 Git 브랜치는 유지됩니다.",
  },
  cancel: { en: "Cancel", ko: "취소" },
  deletePermanently: { en: "Delete permanently", ko: "영구 삭제" },
  deleteOne: {
    en: "Permanently delete {count} loaded archived task?",
    ko: "불러온 보관 작업 {count}개를 영구 삭제할까요?",
  },
  deleteMany: {
    en: "Permanently delete {count} loaded archived tasks?",
    ko: "불러온 보관 작업 {count}개를 영구 삭제할까요?",
  },
} satisfies Messages;
