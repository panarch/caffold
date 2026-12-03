import type { Messages } from "#app/localization.js";

export const copy = {
  taskArchived: { en: "Task archived", ko: "작업 보관됨" },
  taskWasArchived: {
    en: "This Task was archived.",
    ko: "이 작업이 보관되었습니다.",
  },
  restoreItOpenConversationAgain: {
    en: "Restore it to open its conversation again.",
    ko: "복원하면 대화를 다시 열 수 있습니다.",
  },
  taskNotFound: { en: "Task not found", ko: "작업을 찾을 수 없음" },
  caffoldHasNoRecordTask: {
    en: "Caffold has no record of this Task.",
    ko: "Caffold에 이 작업의 기록이 없습니다.",
  },
  itMayHaveBeenDeletedOrLinkMayBe: {
    en: "It may have been deleted, or the link may be wrong.",
    ko: "삭제되었거나 링크가 잘못되었을 수 있습니다.",
  },
  unavailableTask: { en: "Unavailable Task", ko: "사용할 수 없는 작업" },
  restore: { en: "Restore", ko: "복원" },
  restoringTask: { en: "Restoring Task…", ko: "작업 복원 중…" },
} satisfies Messages;
