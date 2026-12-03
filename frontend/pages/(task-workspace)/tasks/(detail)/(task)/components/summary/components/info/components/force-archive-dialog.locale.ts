import type { Messages } from "#app/localization.js";

export const copy = {
  discardChangesAndArchive: {
    en: "Discard changes and archive?",
    ko: "변경 사항을 버리고 보관할까요?",
    ja: "変更を破棄してアーカイブしますか？",
    es: "¿Descartar cambios y archivar?",
  },
  deletesTaskSWorktreeFolderIncludingUncommittedChangesUntracked: {
    en: "This deletes the Task's worktree folder, including uncommitted changes, untracked files, and ignored files. Discarded changes cannot be restored.",
    ko: "미커밋 변경 사항, 추적되지 않은 파일, 무시된 파일을 포함한 작업의 워크트리 폴더를 삭제합니다. 버린 변경 사항은 복구할 수 없습니다.",
    ja: "未コミットの変更、未追跡ファイル、無視対象のファイルを含め、タスクのワークツリーフォルダーを削除します。破棄した変更は復元できません。",
    es: "Se eliminará la carpeta del árbol de trabajo de la tarea, incluidos los cambios sin commit y los archivos sin seguimiento o ignorados. Los cambios descartados no se pueden recuperar.",
  },
  conversationAndLocalGitBranchesWillBeKept: {
    en: "The conversation and local Git branches will be kept.",
    ko: "대화와 로컬 Git 브랜치는 유지됩니다.",
    ja: "会話とローカルGitブランチは保持されます。",
    es: "La conversación y las ramas locales de Git se mantendrán.",
  },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル", es: "Cancelar" },
  discardChangesAndArchive2: {
    en: "Discard changes and archive",
    ko: "변경 사항을 버리고 보관",
    ja: "変更を破棄してアーカイブ",
    es: "Descartar cambios y archivar",
  },
} satisfies Messages;
