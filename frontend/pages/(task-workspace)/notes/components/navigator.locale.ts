import type { Messages } from "#app/localization.js";

export const copy = {
  loadingNotes: { en: "Loading notes…", ko: "노트 불러오는 중…" },
  noNotesYetAskAgentInTaskSaveOne: {
    en: "No notes yet. Ask an agent in a Task to save one.",
    ko: "아직 노트가 없습니다. 작업에서 에이전트에게 노트를 저장해 달라고 요청하세요.",
  },
  cancelNoteSelection: { en: "Cancel note selection", ko: "노트 선택 취소" },
  closeSideBySide: { en: "Close side by side", ko: "나란히 보기 닫기" },
  notes: { en: "Notes", ko: "노트" },
  returnOpenNote: {
    en: "Return to the open note",
    ko: "열려 있는 노트로 돌아가기",
  },
  chooseNoteReadAlongside: {
    en: "Choose a note to read alongside",
    ko: "나란히 읽을 노트 선택",
  },
  chooseAnotherNote: { en: "Choose another note", ko: "다른 노트 선택" },
  retryLoadingNotes: { en: "Retry loading notes", ko: "노트 다시 불러오기" },
  retry: { en: "Retry", ko: "다시 시도" },
} satisfies Messages;
