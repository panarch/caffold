import type { Messages } from "#app/localization.js";

export const copy = {
  forkTask: {
    en: "Fork task",
    ko: "작업 복제",
    ja: "タスクを複製",
    es: "Duplicar tarea",
  },
  forking: { en: "Forking…", ko: "복제 중…", ja: "複製中…", es: "Duplicando…" },
  openForkedTask: {
    en: "Open forked task",
    ko: "복제한 작업 열기",
    ja: "複製したタスクを開く",
    es: "Abrir tarea duplicada",
  },
  copiesTaskSConversationIntoNewTaskInFolder: {
    en: "Copies this Task's conversation into a new Task in the folder you choose.",
    ko: "선택한 폴더에 이 작업의 대화 기록을 이어받는 새 작업을 만듭니다.",
    ja: "このタスクの会話内容を、選択したフォルダの新しいタスクにコピーします。",
    es: "Copia la conversación de esta tarea en una nueva tarea en la carpeta que elijas.",
  },
  newTaskWonTHaveChangesInTaskS: {
    en: "The new Task won't have the changes in this Task's worktree.",
    ko: "새 작업에는 이 작업의 워크트리 변경 사항이 포함되지 않습니다.",
    ja: "このタスクのワークツリーで行った変更は、新しいタスクには引き継がれません。",
    es: "La nueva tarea no tendrá los cambios en el árbol de trabajo de esta tarea.",
  },
  filesAreNotCopied: {
    en: "Files are not copied.",
    ko: "파일은 복사되지 않습니다.",
    ja: "ファイルはコピーされません。",
    es: "Los archivos no se copian.",
  },
  folder: { en: "Folder", ko: "폴더", ja: "フォルダ", es: "Carpeta" },
  cancel: { en: "Cancel", ko: "취소", ja: "キャンセル", es: "Cancelar" },
  agentDidNotReturnDistinctForkedTask: {
    en: "The agent did not return a distinct forked Task.",
    ko: "에이전트가 원본과 다른 새 작업을 반환하지 않았습니다.",
    ja: "エージェントから複製先の新しいタスクが返されませんでした。",
    es: "El agente no devolvió una tarea duplicada distinta.",
  },
  forkedTaskWasCreatedButCouldNotBeOpened: {
    en: "The forked Task was created but could not be opened. Retry to open the same Task.",
    ko: "작업을 복제했지만 열지 못했습니다. 다시 시도하면 같은 작업이 열립니다.",
    ja: "複製したタスクを作成しましたが、開けませんでした。再試行すると同じタスクを開きます。",
    es: "La tarea duplicada se creó pero no se pudo abrir. Intente nuevamente para abrir la misma tarea.",
  },
  forkResultUnknownCheckTaskListBeforeRetrying: {
    en: " The fork result is unknown. Check the Task list before retrying.",
    ko: " 복제 결과를 확인할 수 없습니다. 다시 시도하기 전에 작업 목록을 확인하세요.",
    ja: " 複製の結果は不明です。再試行する前にタスク一覧を確認してください。",
    es: " Se desconoce el resultado de la duplicación. Revisa la lista de tareas antes de reintentar.",
  },
} satisfies Messages;
