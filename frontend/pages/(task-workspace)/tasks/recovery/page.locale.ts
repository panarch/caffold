import type { Messages } from "#app/localization.js";

export const copy = {
  codexThreadCouldNotBeFoundCaffoldWillRemove: {
    en: "The Codex Thread could not be found. Caffold will remove its membership and managed Task resources. This cannot be undone.",
    ko: "Codex 스레드를 찾지 못했습니다. Caffold에서 해당 연결과 관리 중인 작업 리소스를 제거합니다. 되돌릴 수 없습니다.",
  },
  restoringTask: { en: "Restoring Task…", ko: "작업 복원 중…" },
  movingTaskArchived: {
    en: "Moving Task to Archived…",
    ko: "작업을 보관함으로 옮기는 중…",
  },
  removingTaskFromCaffold: {
    en: "Removing Task from Caffold…",
    ko: "Caffold에서 작업을 제거하는 중…",
  },
  checkingTaskState: { en: "Checking Task state…", ko: "작업 상태 확인 중…" },
  taskRecovery: { en: "Task recovery", ko: "작업 복구" },
  checkingRecoveryState: {
    en: "Checking recovery state…",
    ko: "복구 상태 확인 중…",
  },
  removeTaskFromCaffold: {
    en: "Remove this Task from Caffold?",
    ko: "이 작업을 Caffold에서 제거할까요?",
  },
  cancel: { en: "Cancel", ko: "취소" },
  removeTask: { en: "Remove Task", ko: "작업 제거" },
  restoreActive: { en: "Restore to Active", ko: "활성 목록으로 복원" },
  moveArchived: { en: "Move to Archived", ko: "보관함으로 이동" },
  archive: { en: "Archive", ko: "보관" },
  removeFromCaffold: { en: "Remove from Caffold", ko: "Caffold에서 제거" },
  recheck: { en: "Recheck", ko: "다시 확인" },
  recheckTask: { en: "Recheck Task", ko: "작업 다시 확인" },
  unavailableTask: { en: "Unavailable Task", ko: "사용할 수 없는 작업" },
  thread: { en: "Thread", ko: "스레드" },
  recoveredTaskResponseIncomplete: {
    en: "Recovered Task response is incomplete.",
    ko: "복구된 작업 응답이 불완전합니다.",
  },
  restoredTaskResponseIncomplete: {
    en: "Restored Task response is incomplete.",
    ko: "복원된 작업 응답이 불완전합니다.",
  },
  recheckedTaskResponseMissingRecoveryState: {
    en: "Rechecked Task response is missing recovery state.",
    ko: "다시 확인한 작업 응답에 복구 상태가 없습니다.",
  },
  archivedTaskResponseMissingTask: {
    en: "Archived Task response is missing its Task.",
    ko: "보관 응답에 작업이 없습니다.",
  },
  archivedInCodex: { en: "Archived in Codex", ko: "Codex에서 보관됨" },
  taskStillActiveInCaffold: {
    en: "This Task is still Active in Caffold.",
    ko: "이 작업은 Caffold에서 아직 활성 상태입니다.",
  },
  restoreItOrMoveItArchivedHereAsWell: {
    en: "Restore it, or move it to Archived here as well.",
    ko: "복원하거나 여기서도 보관함으로 옮기세요.",
  },
  threadUnavailable: { en: "Thread unavailable", ko: "스레드 사용 불가" },
  caffoldStillHasTask: {
    en: "Caffold still has this Task.",
    ko: "Caffold에 이 작업이 남아 있습니다.",
  },
  codexThreadCouldNotBeFound: {
    en: "Its Codex Thread could not be found.",
    ko: "연결된 Codex 스레드를 찾지 못했습니다.",
  },
  sectionPlacementPending: {
    en: "Section placement is pending",
    ko: "섹션 배정 대기 중",
  },
  taskRemainsAvailable: {
    en: "This Task remains available.",
    ko: "이 작업은 계속 사용할 수 있습니다.",
  },
  caffoldWillRetrySectionPlacement: {
    en: "Caffold will retry its Section placement.",
    ko: "섹션 배정을 다시 시도합니다.",
  },
  recoveryTemporarilyUnavailable: {
    en: "Recovery temporarily unavailable",
    ko: "일시적으로 복구할 수 없음",
  },
  caffoldCouldNotConfirmTaskSCurrentCodexState: {
    en: "Caffold could not confirm this Task's current Codex state.",
    ko: "이 작업의 현재 Codex 상태를 확인하지 못했습니다.",
  },
  recheckWhenCodexAvailable: {
    en: "Recheck when Codex is available.",
    ko: "Codex를 사용할 수 있을 때 다시 확인하세요.",
  },
  recoveryRequired: { en: "Recovery required", ko: "복구 필요" },
  taskRemainsVisible: {
    en: "This Task remains visible.",
    ko: "이 작업은 계속 표시됩니다.",
  },
  caffoldWillKeepTryingReconcileCodexState: {
    en: "Caffold will keep trying to reconcile its Codex state.",
    ko: "Codex 상태를 계속 확인합니다.",
  },
} satisfies Messages;
