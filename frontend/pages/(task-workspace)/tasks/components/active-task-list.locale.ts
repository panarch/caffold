import type { Messages } from "#app/localization.js";

export const copy = {
  workspaceLiveUpdatesAreUnavailable: {
    en: "Workspace live updates are unavailable.",
    ko: "작업 공간의 실시간 업데이트를 사용할 수 없습니다.",
    ja: "ワークスペースのライブアップデートは利用できません。",
  },
  caffoldTasks: {
    en: "Caffold Tasks",
    ko: "Caffold 작업",
    ja: "Caffoldタスク",
  },
  caffoldTaskLedgerUnavailable: {
    en: "Caffold Task ledger unavailable.",
    ko: "Caffold 작업 기록을 사용할 수 없습니다.",
    ja: "Caffoldタスク領収簿が利用できません。",
  },
  taskListRecoveryFailed: {
    en: "Task list recovery failed.",
    ko: "작업 목록을 복구하지 못했습니다.",
    ja: "タスクリストの復元に失敗しました。",
  },
  loading: { en: "Loading...", ko: "불러오는 중…", ja: "読み込み中…" },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行" },
  noActiveTasks: {
    en: "No active Tasks",
    ko: "활성 작업 없음",
    ja: "アクティブなタスクはありません",
  },
  newTask: { en: "New Task", ko: "새 작업", ja: "新規タスク" },
  moveWasnTSavedMoveItAgainRetry: {
    en: "Move wasn't saved. Move it again to retry.",
    ko: "이동을 저장하지 못했습니다. 다시 옮겨 주세요.",
    ja: "移動が保存されませんでした。もう一度移動して再試行してください。",
  },
  couldNotMoveSubjectTitleSavedOrderWasRestoredMove: {
    en: "Could not move {subjectTitle}. The saved order was restored. Move it again to retry.",
    ko: "{subjectTitle} 항목을 옮기지 못해 저장된 순서로 복구했습니다. 다시 옮겨 주세요.",
    ja: "{subjectTitle}を移動できませんでした。保存されていた順序に戻しました。移動を再試行してください。",
  },
  labelAlreadyFirst: {
    en: "{label} is already first.",
    ko: "{label} 항목이 이미 처음에 있습니다.",
    ja: "{label}はすでに1位です。",
  },
  labelAlreadyLast: {
    en: "{label} is already last.",
    ko: "{label} 항목이 이미 마지막에 있습니다.",
    ja: "{label}はすでに最後です。",
  },
  titleAlreadyFirstInWhere: {
    en: "{title} is already first in {where}.",
    ko: "{title} 항목이 {where}에서 이미 처음에 있습니다.",
    ja: "{title}はすでに{where}の先頭にあります。",
  },
  titleAlreadyLastInWhere: {
    en: "{title} is already last in {where}.",
    ko: "{title} 항목이 {where}에서 이미 마지막에 있습니다.",
    ja: "{title}はすでに{where}の最後にあります。",
  },
  titleMovedPositionPositionLengthInSection: {
    en: "{title} moved to position {position} of {length} in {section}.",
    ko: "{section}에서 {title} 항목을 총 {length}개 중 {position}번째로 옮겼습니다.",
    ja: "{title}を{section}の {length} 件中 {position} 番目に移動しました。",
  },
  sectionSectionMovedPositionPositionLength: {
    en: "Section {section} moved to position {position} of {length}.",
    ko: "{section} 섹션을 총 {length}개 중 {position}번째로 옮겼습니다.",
    ja: "セクション{section}は{length}の{position}の位置に移されました。",
  },
} satisfies Messages;
