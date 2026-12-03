import type { Messages } from "#app/localization.js";

export const copy = {
  open: { en: "OPEN", ko: "열림", ja: "開いている" },
  closed: { en: "CLOSED", ko: "닫힘", ja: "閉じた" },
  merged: { en: "MERGED", ko: "병합됨", ja: "統合された" },
  approved: { en: "APPROVED", ko: "승인됨", ja: "認可された" },
  changesRequested: {
    en: "CHANGES_REQUESTED",
    ko: "변경 요청됨",
    ja: "変更要求",
  },
  commented: { en: "COMMENTED", ko: "의견 남김", ja: "コメントされた" },
  dismissed: { en: "DISMISSED", ko: "리뷰 취소됨", ja: "解雇された" },
  pending: { en: "PENDING", ko: "대기 중", ja: "目前の" },
} satisfies Messages;
