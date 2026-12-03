import type { Messages } from "#app/localization.js";

export const copy = {
  restoredTaskResponseMissingCanonicalTask: {
    en: "Restored Task response is missing its canonical Task.",
    ko: "복원 응답에 기준 작업이 없습니다.",
  },
  loading: { en: "Loading...", ko: "불러오는 중…" },
  retry: { en: "Retry", ko: "다시 시도" },
  noArchivedCaffoldTasks: {
    en: "No archived Caffold tasks.",
    ko: "보관된 Caffold 작업이 없습니다.",
  },
  archived: { en: "Archived", ko: "보관됨" },
  archivedCaffoldTasks: {
    en: "Archived Caffold Tasks",
    ko: "보관된 Caffold 작업",
  },
  gitRepository: { en: "Git repository", ko: "Git 저장소" },
  directory: { en: "Directory", ko: "디렉터리" },
  deleteLoadedArchivedTasksInGroupName: {
    en: "Delete loaded archived tasks in {groupName}",
    ko: "{groupName}에서 불러온 보관 작업 삭제",
  },
  restoringTitle: { en: "Restoring {title}", ko: "{title} 복원 중" },
  retryRestoringTitle: {
    en: "Retry restoring {title}",
    ko: "{title} 복원 다시 시도",
  },
  restoreTitle: { en: "Restore {title}", ko: "{title} 복원" },
  deletingTitle: { en: "Deleting {title}", ko: "{title} 삭제 중" },
  retryDeletingTitle: {
    en: "Retry deleting {title}",
    ko: "{title} 삭제 다시 시도",
  },
  deleteTitle: { en: "Delete {title}", ko: "{title} 삭제" },
  conversationUnavailableRestoreNotAvailable: {
    en: "Conversation unavailable; restore is not available",
    ko: "대화를 사용할 수 없어 복구할 수 없습니다",
  },
  restoringTask: { en: "Restoring task", ko: "작업 복원 중" },
  restoreTask: { en: "Restore task", ko: "작업 복원" },
  linkedWorktreeRetained: {
    en: "Linked worktree retained",
    ko: "연결된 워크트리 유지",
  },
  deletingTask: { en: "Deleting task", ko: "작업 삭제 중" },
  permanentlyDeleteTask: {
    en: "Permanently delete task",
    ko: "작업 영구 삭제",
  },
  loadingMoreArchivedTasks: {
    en: "Loading more archived tasks...",
    ko: "보관된 작업 더 불러오는 중…",
  },
  retryLoadingMoreArchivedTasks: {
    en: "Retry loading more archived tasks",
    ko: "보관된 작업 추가 로드 다시 시도",
  },
  loadMoreArchivedTasks: {
    en: "Load more archived tasks",
    ko: "보관된 작업 더 불러오기",
  },
} satisfies Messages;
