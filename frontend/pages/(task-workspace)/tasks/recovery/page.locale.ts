import type { Messages } from "#app/localization.js";

export const copy = {
  codexThreadCouldNotBeFoundCaffoldWillRemove: {
    en: "The Codex Thread could not be found. Caffold will remove its membership and managed Task resources. This cannot be undone.",
    ko: "Codex 스레드를 찾지 못했습니다. Caffold에서 해당 연결과 관리 중인 작업 리소스를 제거합니다. 되돌릴 수 없습니다.",
    ja: "Codex スレッドが見つかりませんでした。 Caffold はメンバーシップと管理されたタスク リソースを削除します。 これは元に戻すことができません。",
  },
  restoringTask: {
    en: "Restoring Task…",
    ko: "작업 복원 중…",
    ja: "復元タスクを進行中…",
  },
  movingTaskArchived: {
    en: "Moving Task to Archived…",
    ko: "작업을 보관함으로 옮기는 중…",
    ja: "タスクをアーカイブに移行する…",
  },
  removingTaskFromCaffold: {
    en: "Removing Task from Caffold…",
    ko: "Caffold에서 작업을 제거하는 중…",
    ja: "Caffoldからタスクを削除する…",
  },
  checkingTaskState: {
    en: "Checking Task state…",
    ko: "작업 상태 확인 중…",
    ja: "タスクのステータスを確認中…",
  },
  taskRecovery: { en: "Task recovery", ko: "작업 복구", ja: "タスクの復元" },
  checkingRecoveryState: {
    en: "Checking recovery state…",
    ko: "복구 상태 확인 중…",
    ja: "回復状態を確認中…",
  },
  removeTaskFromCaffold: {
    en: "Remove this Task from Caffold?",
    ko: "이 작업을 Caffold에서 제거할까요?",
    ja: "Caffoldからこのタスクを削除しますか？",
  },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル" },
  removeTask: { en: "Remove Task", ko: "작업 제거", ja: "タスクを削除する" },
  restoreActive: {
    en: "Restore to Active",
    ko: "활성 목록으로 복원",
    ja: "アクティブに戻す",
  },
  moveArchived: {
    en: "Move to Archived",
    ko: "보관함으로 이동",
    ja: "アーカイブに移す",
  },
  archive: { en: "Archive", ko: "보관", ja: "アーカイブ" },
  removeFromCaffold: {
    en: "Remove from Caffold",
    ko: "Caffold에서 제거",
    ja: "Caffoldから削除する",
  },
  recheck: { en: "Recheck", ko: "다시 확인", ja: "再確認する" },
  recheckTask: {
    en: "Recheck Task",
    ko: "작업 다시 확인",
    ja: "タスクを再確認する",
  },
  unavailableTask: {
    en: "Unavailable Task",
    ko: "사용할 수 없는 작업",
    ja: "利用できないタスク",
  },
  thread: { en: "Thread", ko: "스레드", ja: "スレッド" },
  recoveredTaskResponseIncomplete: {
    en: "Recovered Task response is incomplete.",
    ko: "복구된 작업 응답이 불완전합니다.",
    ja: "回復したタスクの応答が不完全です。",
  },
  restoredTaskResponseIncomplete: {
    en: "Restored Task response is incomplete.",
    ko: "복원된 작업 응답이 불완전합니다.",
    ja: "復元されたタスクの応答が不完全です。",
  },
  recheckedTaskResponseMissingRecoveryState: {
    en: "Rechecked Task response is missing recovery state.",
    ko: "다시 확인한 작업 응답에 복구 상태가 없습니다.",
    ja: "再度確認したタスクの応答には、リカバリ状態が欠落しています。",
  },
  archivedTaskResponseMissingTask: {
    en: "Archived Task response is missing its Task.",
    ko: "보관 응답에 작업이 없습니다.",
    ja: "アーカイブされたタスクの回答にタスクがありません。",
  },
  archivedInCodex: {
    en: "Archived in Codex",
    ko: "Codex에서 보관됨",
    ja: "Codex でアーカイブ済み",
  },
  taskStillActiveInCaffold: {
    en: "This Task is still Active in Caffold.",
    ko: "이 작업은 Caffold에서 아직 활성 상태입니다.",
    ja: "このタスクはCaffoldでまだアクティブです。",
  },
  restoreItOrMoveItArchivedHereAsWell: {
    en: "Restore it, or move it to Archived here as well.",
    ko: "복원하거나 여기서도 보관함으로 옮기세요.",
    ja: "それを復元するか、ここにアーカイブに移すこともできます。",
  },
  threadUnavailable: {
    en: "Thread unavailable",
    ko: "스레드 사용 불가",
    ja: "スレッド不可用",
  },
  caffoldStillHasTask: {
    en: "Caffold still has this Task.",
    ko: "Caffold에 이 작업이 남아 있습니다.",
    ja: "Caffoldにはまだこのタスクがあります。",
  },
  codexThreadCouldNotBeFound: {
    en: "Its Codex Thread could not be found.",
    ko: "연결된 Codex 스레드를 찾지 못했습니다.",
    ja: "そのCodexスレッドが見つかりませんでした。",
  },
  sectionPlacementPending: {
    en: "Section placement is pending",
    ko: "섹션 배정 대기 중",
    ja: "セクションの配置は保留中です",
  },
  taskRemainsAvailable: {
    en: "This Task remains available.",
    ko: "이 작업은 계속 사용할 수 있습니다.",
    ja: "このタスクは引き続き使用可能です。",
  },
  caffoldWillRetrySectionPlacement: {
    en: "Caffold will retry its Section placement.",
    ko: "섹션 배정을 다시 시도합니다.",
    ja: "Caffold はセクションの配置を再度試行します。",
  },
  recoveryTemporarilyUnavailable: {
    en: "Recovery temporarily unavailable",
    ko: "일시적으로 복구할 수 없음",
    ja: "一時的に回復が利用できません。",
  },
  caffoldCouldNotConfirmTaskSCurrentCodexState: {
    en: "Caffold could not confirm this Task's current Codex state.",
    ko: "이 작업의 현재 Codex 상태를 확인하지 못했습니다.",
    ja: "Caffold は、このタスクの現在の Codex 状態を確認できませんでした。",
  },
  recheckWhenCodexAvailable: {
    en: "Recheck when Codex is available.",
    ko: "Codex를 사용할 수 있을 때 다시 확인하세요.",
    ja: "Codexが利用可能になったら再度確認してください。",
  },
  recoveryRequired: {
    en: "Recovery required",
    ko: "복구 필요",
    ja: "回復が必要",
  },
  taskRemainsVisible: {
    en: "This Task remains visible.",
    ko: "이 작업은 계속 표시됩니다.",
    ja: "このタスクは表示され続けます。",
  },
  caffoldWillKeepTryingReconcileCodexState: {
    en: "Caffold will keep trying to reconcile its Codex state.",
    ko: "Codex 상태를 계속 확인합니다.",
    ja: "Caffoldは、Codexの状態を調整しようと継続的に努力します。",
  },
} satisfies Messages;
