import type { Messages } from "#app/localization.js";

export const copy = {
  workspaceLiveUpdatesAreUnavailable: {
    en: "Workspace live updates are unavailable.",
    ko: "작업 공간의 실시간 업데이트를 사용할 수 없습니다.",
  },
  caffoldTasks: { en: "Caffold Tasks", ko: "Caffold 작업" },
  caffoldTaskLedgerUnavailable: {
    en: "Caffold Task ledger unavailable.",
    ko: "Caffold 작업 기록을 사용할 수 없습니다.",
  },
  taskListRecoveryFailed: {
    en: "Task list recovery failed.",
    ko: "작업 목록을 복구하지 못했습니다.",
  },
  loading: { en: "Loading...", ko: "불러오는 중…" },
  retry: { en: "Retry", ko: "다시 시도" },
  noActiveTasks: { en: "No active Tasks", ko: "활성 작업 없음" },
  newTask: { en: "New Task", ko: "새 작업" },
  moveWasnTSavedMoveItAgainRetry: {
    en: "Move wasn't saved. Move it again to retry.",
    ko: "이동을 저장하지 못했습니다. 다시 옮겨 주세요.",
  },
  couldNotMoveSubjectTitleSavedOrderWasRestoredMove: {
    en: "Could not move {subjectTitle}. The saved order was restored. Move it again to retry.",
    ko: "{subjectTitle} 항목을 옮기지 못해 저장된 순서로 복구했습니다. 다시 옮겨 주세요.",
  },
  labelAlreadyFirst: {
    en: "{label} is already first.",
    ko: "{label} 항목이 이미 처음에 있습니다.",
  },
  labelAlreadyLast: {
    en: "{label} is already last.",
    ko: "{label} 항목이 이미 마지막에 있습니다.",
  },
  titleAlreadyFirstInWhere: {
    en: "{title} is already first in {where}.",
    ko: "{title} 항목이 {where}에서 이미 처음에 있습니다.",
  },
  titleAlreadyLastInWhere: {
    en: "{title} is already last in {where}.",
    ko: "{title} 항목이 {where}에서 이미 마지막에 있습니다.",
  },
  titleMovedPositionPositionLengthInSection: {
    en: "{title} moved to position {position} of {length} in {section}.",
    ko: "{section}에서 {title} 항목을 총 {length}개 중 {position}번째로 옮겼습니다.",
  },
  sectionSectionMovedPositionPositionLength: {
    en: "Section {section} moved to position {position} of {length}.",
    ko: "{section} 섹션을 총 {length}개 중 {position}번째로 옮겼습니다.",
  },
} satisfies Messages;
