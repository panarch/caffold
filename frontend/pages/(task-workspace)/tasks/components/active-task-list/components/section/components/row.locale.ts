import type { Messages } from "#app/localization.js";

export const copy = {
  reorderTitleUseUpAndDownArrowKeysMove: {
    en: "Reorder {title}. Use Up and Down arrow keys to move.",
    ko: "{title} 순서 변경. 위아래 화살표 키로 이동하세요.",
  },
  reorder: { en: "Reorder", ko: "순서 변경" },
  openTaskRecoveryTitle: {
    en: "Open task recovery: {title}",
    ko: "작업 복구 열기: {title}",
  },
  openTaskTitle: { en: "Open task: {title}", ko: "작업 열기: {title}" },
  linkedWorktree: { en: "Linked worktree", ko: "연결된 워크트리" },
  archivedInCodex: { en: "Archived in Codex", ko: "Codex에서 보관됨" },
  threadUnavailable: { en: "Thread unavailable", ko: "스레드 사용 불가" },
  temporarilyUnavailable: {
    en: "Temporarily unavailable",
    ko: "일시적으로 사용 불가",
  },
  sectionPlacementPending: {
    en: "Section placement pending",
    ko: "섹션 배정 대기 중",
  },
  recoveryRequired: { en: "Recovery required", ko: "복구 필요" },
} satisfies Messages;
