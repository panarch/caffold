import type { Messages } from "#app/localization.js";

export const copy = {
  taskArchived: {
    en: "Task archived",
    ko: "작업 보관됨",
    ja: "タスクがアーカイブされました。",
    es: "Tarea archivada",
  },
  taskWasArchived: {
    en: "This Task was archived.",
    ko: "이 작업이 보관되었습니다.",
    ja: "このタスクはアーカイブされました。",
    es: "Esta tarea ha sido archivada.",
  },
  restoreItOpenConversationAgain: {
    en: "Restore it to open its conversation again.",
    ko: "복원하면 대화를 다시 열 수 있습니다.",
    ja: "それを復元して、その会話を再び開きます。",
    es: "Restauralo para abrir su conversación de nuevo.",
  },
  taskNotFound: {
    en: "Task not found",
    ko: "작업을 찾을 수 없음",
    ja: "タスクが見つかりません",
    es: "Tarea no encontrada",
  },
  caffoldHasNoRecordTask: {
    en: "Caffold has no record of this Task.",
    ko: "Caffold에 이 작업의 기록이 없습니다.",
    ja: "Caffoldにはこのタスクの記録がありません。",
    es: "Caffold no tiene ningún registro de esta tarea.",
  },
  itMayHaveBeenDeletedOrLinkMayBe: {
    en: "It may have been deleted, or the link may be wrong.",
    ko: "삭제되었거나 링크가 잘못되었을 수 있습니다.",
    ja: "削除されたか、リンクが間違っている可能性があります。",
    es: "Puede que haya sido eliminado o el enlace pueda estar incorrecto.",
  },
  unavailableTask: {
    en: "Unavailable Task",
    ko: "사용할 수 없는 작업",
    ja: "利用できないタスク",
    es: "Tarea no disponible",
  },
  restore: { en: "Restore", ko: "복원", ja: "復元", es: "Restaurar" },
  restoringTask: {
    en: "Restoring Task…",
    ko: "작업 복원 중…",
    ja: "復元タスクを進行中…",
    es: "Restaurando la tarea…",
  },
} satisfies Messages;
