import type { Messages } from "#app/localization.js";

export const copy = {
  deleteTaskWithMissingWorktree: {
    en: "Delete task with missing worktree?",
    ko: "워크트리가 없는 작업을 삭제할까요?",
    ja: "ワークツリーが見つからないタスクを削除しますか？",
    es: "¿Eliminar tarea con árbol de trabajo faltante?",
  },
  deleteTaskAndRemainingWorktreeFiles: {
    en: "Delete task and remaining worktree files?",
    ko: "작업과 남은 워크트리 파일을 삭제할까요?",
    ja: "タスクと残っているワークツリーのファイルを削除しますか？",
    es: "¿Eliminar la tarea y los archivos restantes de su árbol de trabajo?",
  },
  worktreeFolderMissingPermanentlyDeletesConversationAndCaffoldOwned: {
    en: "The worktree folder is missing. This permanently deletes this conversation and Caffold-owned task data. This cannot be undone.",
    ko: "워크트리 폴더가 없습니다. 이 대화와 Caffold가 관리하는 작업 데이터를 영구 삭제합니다. 되돌릴 수 없습니다.",
    ja: "ワークツリーのフォルダーが見つかりません。この会話と Caffold が管理するタスクデータを完全に削除します。元に戻せません。",
    es: "No se encontró la carpeta del árbol de trabajo. Se eliminarán definitivamente esta conversación y los datos de la tarea que gestiona Caffold. Esta acción es irreversible.",
  },
  caffoldCannotCheckForUncommittedChangesInWorktreePermanently: {
    en: "Caffold cannot check for uncommitted changes in this worktree. This permanently deletes the remaining worktree files, this conversation, and Caffold-owned task data. This cannot be undone.",
    ko: "이 워크트리의 미커밋 변경 사항을 확인할 수 없습니다. 계속하면 남은 워크트리 파일과 이 대화, Caffold가 관리하는 작업 데이터를 영구 삭제합니다. 되돌릴 수 없습니다.",
    ja: "このワークツリーの未コミットの変更を確認できません。残っているワークツリーのファイル、この会話、Caffold が管理するタスクデータを完全に削除します。元に戻せません。",
    es: "Caffold no puede comprobar si quedan cambios sin commit en este árbol de trabajo. Se eliminarán definitivamente los archivos restantes, esta conversación y los datos de la tarea que gestiona Caffold. Esta acción es irreversible.",
  },
  localGitBranchesWillBeKept: {
    en: "Local Git branches will be kept.",
    ko: "로컬 Git 브랜치는 유지됩니다.",
    ja: "ローカルGitブランチは保持されます。",
    es: "Se mantendrán las ramas locales de Git.",
  },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル", es: "Cancelar" },
  deleteTask: {
    en: "Delete task",
    ko: "작업 삭제",
    ja: "タスクを削除",
    es: "Eliminar tarea",
  },
  deleting: {
    en: "Deleting…",
    ko: "삭제 중…",
    ja: "削除中…",
    es: "Eliminando…",
  },
} satisfies Messages;
