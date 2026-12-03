import type { Messages } from "#app/localization.js";

export const copy = {
  archiveTask: { en: "Archive task", ko: "작업 보관" },
  reconnectSectionFolder: {
    en: "Reconnect Section folder",
    ko: "섹션 폴더 다시 연결",
  },
  deleteTask: { en: "Delete task", ko: "작업 삭제" },
  retry: { en: "Retry", ko: "다시 시도" },
  selectTask: { en: "Select a task.", ko: "작업을 선택하세요." },
  taskDetailsAreTemporarilyUnavailable: {
    en: "Task details are temporarily unavailable.",
    ko: "일시적으로 작업 상세 정보를 사용할 수 없습니다.",
  },
  loadingTaskContext: {
    en: "Loading Task context...",
    ko: "작업 컨텍스트 불러오는 중…",
  },
  taskArchiveIncomplete: {
    en: "Task archive is incomplete.",
    ko: "작업 보관이 완료되지 않았습니다.",
  },
  taskWorktreeUnavailable: {
    en: "The task worktree is unavailable.",
    ko: "작업 워크트리를 사용할 수 없습니다.",
  },
  archiving: { en: "Archiving...", ko: "보관 중…" },
} satisfies Messages;
