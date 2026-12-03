import type { Messages } from "#app/localization.js";

export const copy = {
  loadingNotes: {
    en: "Loading notes…",
    ko: "노트 불러오는 중…",
    ja: "ノートを読み込み中…",
    es: "Cargando notas…",
  },
  noNotesYetAskAgentInTaskSaveOne: {
    en: "No notes yet. Ask an agent in a Task to save one.",
    ko: "아직 노트가 없습니다. 작업에서 에이전트에게 노트를 저장해 달라고 요청하세요.",
    ja: "ノートがありません。タスクでエージェントに保存を依頼できます。",
    es: "Todavía no hay notas. Pide a un agente que guarde una desde una tarea.",
  },
  cancelNoteSelection: {
    en: "Cancel note selection",
    ko: "노트 선택 취소",
    ja: "ノートの選択をキャンセル",
    es: "Cancelar la selección de notas",
  },
  closeSideBySide: {
    en: "Close side by side",
    ko: "나란히 보기 닫기",
    ja: "並べた表示を閉じる",
    es: "Cerrar vista en paralelo",
  },
  notes: { en: "Notes", ko: "노트", ja: "ノート", es: "Notas" },
  returnOpenNote: {
    en: "Return to the open note",
    ko: "열려 있는 노트로 돌아가기",
    ja: "開いているノートに戻る",
    es: "Volver a la nota abierta",
  },
  chooseNoteReadAlongside: {
    en: "Choose a note to read alongside",
    ko: "나란히 읽을 노트 선택",
    ja: "並べて読むノートを選択",
    es: "Elige una nota para leer junto",
  },
  chooseAnotherNote: {
    en: "Choose another note",
    ko: "다른 노트 선택",
    ja: "別のノートを選択",
    es: "Elige otra nota",
  },
  retryLoadingNotes: {
    en: "Retry loading notes",
    ko: "노트 다시 불러오기",
    ja: "ノートの読み込みを再試行",
    es: "Reintentar la carga de notas",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行", es: "Reintentar" },
} satisfies Messages;
