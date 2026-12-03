import type { Messages } from "#app/localization.js";

export const copy = {
  open: { en: "OPEN", ko: "열림" },
  closed: { en: "CLOSED", ko: "닫힘" },
  merged: { en: "MERGED", ko: "병합됨" },
  approved: { en: "APPROVED", ko: "승인됨" },
  changesRequested: { en: "CHANGES_REQUESTED", ko: "변경 요청됨" },
  commented: { en: "COMMENTED", ko: "의견 남김" },
  dismissed: { en: "DISMISSED", ko: "리뷰 취소됨" },
  pending: { en: "PENDING", ko: "대기 중" },
} satisfies Messages;
