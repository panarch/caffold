import type { Messages } from "#app/localization.js";

export const copy = {
  deleteTaskWithMissingWorktree: {
    en: "Delete task with missing worktree?",
    ko: "워크트리가 없는 작업을 삭제할까요?",
  },
  deleteTaskAndRemainingWorktreeFiles: {
    en: "Delete task and remaining worktree files?",
    ko: "작업과 남은 워크트리 파일을 삭제할까요?",
  },
  worktreeFolderMissingPermanentlyDeletesConversationAndCaffoldOwned: {
    en: "The worktree folder is missing. This permanently deletes this conversation and Caffold-owned task data. This cannot be undone.",
    ko: "워크트리 폴더가 없습니다. 이 대화와 Caffold가 관리하는 작업 데이터를 영구 삭제합니다. 되돌릴 수 없습니다.",
  },
  caffoldCannotCheckForUncommittedChangesInWorktreePermanently: {
    en: "Caffold cannot check for uncommitted changes in this worktree. This permanently deletes the remaining worktree files, this conversation, and Caffold-owned task data. This cannot be undone.",
    ko: "이 워크트리의 미커밋 변경 사항을 확인할 수 없습니다. 계속하면 남은 워크트리 파일과 이 대화, Caffold가 관리하는 작업 데이터를 영구 삭제합니다. 되돌릴 수 없습니다.",
  },
  localGitBranchesWillBeKept: {
    en: "Local Git branches will be kept.",
    ko: "로컬 Git 브랜치는 유지됩니다.",
  },
  cancel: { en: "Cancel", ko: "취소" },
  deleteTask: { en: "Delete task", ko: "작업 삭제" },
  deleting: { en: "Deleting…", ko: "삭제 중…" },
} satisfies Messages;
