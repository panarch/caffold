import type { Messages } from "#app/localization.js";

export const copy = {
  restoredTaskResponseMissingCanonicalTask: {
    en: "Restored Task response is missing its canonical Task.",
    ko: "복원 응답에 기준 작업이 없습니다.",
    ja: "復元されたタスク応答には、正規のタスクがありません。",
  },
  loading: { en: "Loading...", ko: "불러오는 중…", ja: "読み込み中…" },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行" },
  noArchivedCaffoldTasks: {
    en: "No archived Caffold tasks.",
    ko: "보관된 Caffold 작업이 없습니다.",
    ja: "アーカイブ済みの Caffold タスクはありません。",
  },
  archived: { en: "Archived", ko: "보관됨", ja: "アーカイブ済み" },
  archivedCaffoldTasks: {
    en: "Archived Caffold Tasks",
    ko: "보관된 Caffold 작업",
    ja: "アーカイブ済みの Caffold タスク",
  },
  gitRepository: {
    en: "Git repository",
    ko: "Git 저장소",
    ja: "Git リポジトリ",
  },
  directory: { en: "Directory", ko: "디렉터리", ja: "ディレクトリ" },
  deleteLoadedArchivedTasksInGroupName: {
    en: "Delete loaded archived tasks in {groupName}",
    ko: "{groupName}에서 불러온 보관 작업 삭제",
    ja: "{groupName}で読み込み済みのアーカイブ済みタスクを削除",
  },
  restoringTitle: {
    en: "Restoring {title}",
    ko: "{title} 복원 중",
    ja: "{title}を復元中",
  },
  retryRestoringTitle: {
    en: "Retry restoring {title}",
    ko: "{title} 복원 다시 시도",
    ja: "{title}の復元をもう一度試してください",
  },
  restoreTitle: {
    en: "Restore {title}",
    ko: "{title} 복원",
    ja: "{title}を復元する",
  },
  deletingTitle: {
    en: "Deleting {title}",
    ko: "{title} 삭제 중",
    ja: "{title}を削除中",
  },
  retryDeletingTitle: {
    en: "Retry deleting {title}",
    ko: "{title} 삭제 다시 시도",
    ja: "{title}の削除をもう一度試してください",
  },
  deleteTitle: {
    en: "Delete {title}",
    ko: "{title} 삭제",
    ja: "{title}を削除する",
  },
  conversationUnavailableRestoreNotAvailable: {
    en: "Conversation unavailable; restore is not available",
    ko: "대화를 사용할 수 없어 복구할 수 없습니다",
    ja: "会話は利用できません。復元は利用できません。",
  },
  restoringTask: { en: "Restoring task", ko: "작업 복원 중", ja: "復元タスク" },
  restoreTask: { en: "Restore task", ko: "작업 복원", ja: "タスクを復元" },
  linkedWorktreeRetained: {
    en: "Linked worktree retained",
    ko: "연결된 워크트리 유지",
    ja: "リンクされたワークツリーが保持されます。",
  },
  deletingTask: { en: "Deleting task", ko: "작업 삭제 중", ja: "タスクの削除" },
  permanentlyDeleteTask: {
    en: "Permanently delete task",
    ko: "작업 영구 삭제",
    ja: "タスクを完全に削除",
  },
  loadingMoreArchivedTasks: {
    en: "Loading more archived tasks...",
    ko: "보관된 작업 더 불러오는 중…",
    ja: "アーカイブ済みタスクを追加で読み込み中…",
  },
  retryLoadingMoreArchivedTasks: {
    en: "Retry loading more archived tasks",
    ko: "보관된 작업 추가 로드 다시 시도",
    ja: "アーカイブ済みタスクの読み込みを再試行",
  },
  loadMoreArchivedTasks: {
    en: "Load more archived tasks",
    ko: "보관된 작업 더 불러오기",
    ja: "アーカイブ済みタスクをさらに読み込む",
  },
} satisfies Messages;
