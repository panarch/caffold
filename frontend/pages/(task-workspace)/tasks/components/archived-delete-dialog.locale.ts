import type { Messages } from "#app/localization.js";

export const copy = {
  permanentlyDeleteArchivedTask: {
    en: "Permanently delete archived task?",
    ko: "보관된 작업을 영구 삭제할까요?",
    ja: "アーカイブ済みのタスクを完全に削除しますか？",
    es: "¿Eliminar definitivamente la tarea archivada?",
  },
  deletesAgentConversationHistoryAndCaffoldOwnedTaskData: {
    en: "This deletes the agent conversation history and Caffold-owned task data.",
    ko: "에이전트 대화 기록과 Caffold가 관리하는 작업 데이터를 삭제합니다.",
    ja: "エージェントの会話履歴と Caffold が管理するタスクデータを削除します。",
    es: "Esto elimina el historial de conversaciones del agente y los datos de tareas propiedad de Caffold.",
  },
  itCannotBeRestored: {
    en: "It cannot be restored.",
    ko: "복구할 수 없습니다.",
    ja: "削除したデータは復元できません。",
    es: "No se puede restaurar.",
  },
  yourLocalGitBranchWillBeKept: {
    en: "Your local Git branch will be kept.",
    ko: "로컬 Git 브랜치는 유지됩니다.",
    ja: "あなたのローカルGitブランチは保持されます。",
    es: "Su rama Git local se mantendrá.",
  },
  yourLocalGitBranchesWillBeKept: {
    en: "Your local Git branches will be kept.",
    ko: "로컬 Git 브랜치는 유지됩니다.",
    ja: "あなたのローカルGitブランチは保持されます。",
    es: "Se mantendrán tus ramas Git locales.",
  },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル", es: "Cancelar" },
  deletePermanently: {
    en: "Delete permanently",
    ko: "영구 삭제",
    ja: "完全に削除",
    es: "Eliminar definitivamente",
  },
  deleteOne: {
    en: "Permanently delete {count} loaded archived task?",
    ko: "불러온 보관 작업 {count}개를 영구 삭제할까요?",
    ja: "読み込み済みのアーカイブ済みタスク {count} 件を完全に削除しますか？",
    es: "¿Eliminar definitivamente {count} tarea archivada de las que se muestran?",
  },
  deleteMany: {
    en: "Permanently delete {count} loaded archived tasks?",
    ko: "불러온 보관 작업 {count}개를 영구 삭제할까요?",
    ja: "読み込み済みのアーカイブ済みタスク {count} 件を完全に削除しますか？",
    es: "¿Eliminar definitivamente {count} tareas archivadas de las que se muestran?",
  },
} satisfies Messages;
