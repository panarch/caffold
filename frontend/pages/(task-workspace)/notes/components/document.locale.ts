import type { Messages } from "#app/localization.js";

export const copy = {
  noteNotFound: {
    en: "Note not found",
    ko: "노트를 찾을 수 없음",
    ja: "ノートが見つかりません",
  },
  chooseNoteReadIt: {
    en: "Choose a note to read it.",
    ko: "읽을 노트를 선택하세요.",
    ja: "読むノートを選択してください。",
  },
  loadingNote: {
    en: "Loading note…",
    ko: "노트 불러오는 중…",
    ja: "ノートを読み込み中…",
  },
  noteNoLongerExists: {
    en: "This note no longer exists.",
    ko: "이 노트는 더 이상 존재하지 않습니다.",
    ja: "このノートは削除されています。",
  },
  noteEmpty: {
    en: "This note is empty.",
    ko: "빈 노트입니다.",
    ja: "このノートには内容がありません。",
  },
  backNotes: {
    en: "Back to notes",
    ko: "노트로 돌아가기",
    ja: "ノート一覧に戻る",
  },
  backTask: { en: "Back to task", ko: "작업으로 돌아가기", ja: "タスクに戻る" },
  backPreviousNote: {
    en: "Back to previous note",
    ko: "이전 노트로 돌아가기",
    ja: "前のノートに戻る",
  },
  viewSideBySide: {
    en: "View side by side",
    ko: "나란히 보기",
    ja: "並べて表示",
  },
  closeSideBySide: {
    en: "Close side by side",
    ko: "나란히 보기 닫기",
    ja: "並べた表示を閉じる",
  },
  titleChooseAnotherNote: {
    en: "{title}, choose another note",
    ko: "{title}, 다른 노트 선택",
    ja: "{title}、別のノートを選択",
  },
  retry: { en: "Retry", ko: "다시 시도", ja: "再試行" },
  note: { en: "Note", ko: "노트", ja: "ノート" },
} satisfies Messages;
