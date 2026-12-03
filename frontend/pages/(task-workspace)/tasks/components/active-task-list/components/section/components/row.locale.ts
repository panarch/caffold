import type { Messages } from "#app/localization.js";

export const copy = {
  reorderTitleUseUpAndDownArrowKeysMove: {
    en: "Reorder {title}. Use Up and Down arrow keys to move.",
    ko: "{title} 순서 변경. 위아래 화살표 키로 이동하세요.",
    ja: "{title}を並べ替えます。上下の矢印キーで移動します。",
  },
  reorder: { en: "Reorder", ko: "순서 변경", ja: "並べ替え" },
  openTaskRecoveryTitle: {
    en: "Open task recovery: {title}",
    ko: "작업 복구 열기: {title}",
    ja: "タスク復旧を開く：{title}",
  },
  openTaskTitle: {
    en: "Open task: {title}",
    ko: "작업 열기: {title}",
    ja: "タスク「{title}」を開く",
  },
  linkedWorktree: {
    en: "Linked worktree",
    ko: "연결된 워크트리",
    ja: "リンクされたワークツリー",
  },
  archivedInCodex: {
    en: "Archived in Codex",
    ko: "Codex에서 보관됨",
    ja: "Codex でアーカイブ済み",
  },
  threadUnavailable: {
    en: "Thread unavailable",
    ko: "스레드 사용 불가",
    ja: "スレッド不可用",
  },
  temporarilyUnavailable: {
    en: "Temporarily unavailable",
    ko: "일시적으로 사용 불가",
    ja: "一時的に利用できません",
  },
  sectionPlacementPending: {
    en: "Section placement pending",
    ko: "섹션 배정 대기 중",
    ja: "セクションの配置は保留中です。",
  },
  recoveryRequired: {
    en: "Recovery required",
    ko: "복구 필요",
    ja: "回復が必要",
  },
} satisfies Messages;
