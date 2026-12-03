import type { Messages } from "#app/localization.js";

export const copy = {
  noteNotFound: { en: "Note not found", ko: "노트를 찾을 수 없음" },
  chooseNoteReadIt: {
    en: "Choose a note to read it.",
    ko: "읽을 노트를 선택하세요.",
  },
  loadingNote: { en: "Loading note…", ko: "노트 불러오는 중…" },
  noteNoLongerExists: {
    en: "This note no longer exists.",
    ko: "이 노트는 더 이상 존재하지 않습니다.",
  },
  noteEmpty: { en: "This note is empty.", ko: "빈 노트입니다." },
  backNotes: { en: "Back to notes", ko: "노트로 돌아가기" },
  backTask: { en: "Back to task", ko: "작업으로 돌아가기" },
  backPreviousNote: { en: "Back to previous note", ko: "이전 노트로 돌아가기" },
  viewSideBySide: { en: "View side by side", ko: "나란히 보기" },
  closeSideBySide: { en: "Close side by side", ko: "나란히 보기 닫기" },
  titleChooseAnotherNote: {
    en: "{title}, choose another note",
    ko: "{title}, 다른 노트 선택",
  },
  retry: { en: "Retry", ko: "다시 시도" },
  note: { en: "Note", ko: "노트" },
} satisfies Messages;
