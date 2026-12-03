import type { Messages } from "#app/localization.js";

export const copy = {
  reorderTitleUseUpAndDownArrowKeysMove: {
    en: "Reorder {title}. Use Up and Down arrow keys to move.",
    ko: "{title} 순서 변경. 위아래 화살표 키로 이동하세요.",
    ja: "{title}を並べ替えます。上下の矢印キーで移動します。",
    es: "Reordenar {title}. Usa las teclas de flecha arriba y abajo para mover.",
  },
  reorder: { en: "Reorder", ko: "순서 변경", ja: "並べ替え", es: "Reordenar" },
  openTaskRecoveryTitle: {
    en: "Open task recovery: {title}",
    ko: "작업 복구 열기: {title}",
    ja: "タスク復旧を開く：{title}",
    es: "Recuperación de tareas abierta: {title}",
  },
  openTaskTitle: {
    en: "Open task: {title}",
    ko: "작업 열기: {title}",
    ja: "タスク「{title}」を開く",
    es: "Abrir tarea: {title}",
  },
  linkedWorktree: {
    en: "Linked worktree",
    ko: "연결된 워크트리",
    ja: "リンクされたワークツリー",
    es: "Árbol de trabajo vinculado",
  },
  archivedInCodex: {
    en: "Archived in Codex",
    ko: "Codex에서 보관됨",
    ja: "Codex でアーカイブ済み",
    es: "Archivado en Codex",
  },
  threadUnavailable: {
    en: "Thread unavailable",
    ko: "스레드 사용 불가",
    ja: "スレッド不可用",
    es: "Hilo no disponible",
  },
  temporarilyUnavailable: {
    en: "Temporarily unavailable",
    ko: "일시적으로 사용 불가",
    ja: "一時的に利用できません",
    es: "Temporariamente no disponible",
  },
  sectionPlacementPending: {
    en: "Section placement pending",
    ko: "섹션 배정 대기 중",
    ja: "セクションの配置は保留中です。",
    es: "Colocación de la sección pendiente",
  },
  recoveryRequired: {
    en: "Recovery required",
    ko: "복구 필요",
    ja: "回復が必要",
    es: "Recuperación requerida",
  },
} satisfies Messages;
